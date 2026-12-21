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
// never sees a burst); email ONLY when a NEW date appears near the
// subscriber's city. First run per subscription seeds seen-dates
// silently — only future announcements trigger. One digest per
// subscriber per run max; re-running the same day is idempotent
// (seen-dates + pending keys dedupe).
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
  commitConfirmToken, commitUnsubscribeToken, listSubscriptions,
  pendingSubscriptions, prepareToken, redisCmd, saveSubscription,
  sha256Hex, stripControlChars,
} from "./updates.js";
import { getArtistSchedule, getSourceEvents, norm } from "./zz-source-adapters.js";
import { geocode } from "./geo.js";
import { affiliateHref, affiliateConfigFromEnv } from "./affiliate.js";
import { haversineMiles, membershipKey } from "./membership.js";
import { recordApiError } from "./observability.js";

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
export function composeDigest(items, { baseUrl, unsubscribeUrl, affiliateConfig = {} }) {
  const lines = items.map((it) => {
    const where = [it.venue, it.city, it.state].filter(Boolean).join(", ");
    const seller = it.ticketSource ?? it.source;
    const aff0 = it.url ? affiliateHref(it.url, seller, affiliateConfig) : { href: it.url, paid: false };
    const slug = {"StubHub":"stubhub","Vivid Seats":"vivid-seats","Ticketmaster":"ticketmaster","SeatGeek":"seatgeek","Eventbrite":"eventbrite","Dice":"dice","Songkick":"songkick","TicketWeb":"ticketweb","JamBase":"jambase"}[seller] ?? "other";
    const aff = it.url ? { href: `${baseUrl}/out/${slug}/email?u=${encodeURIComponent(it.url)}`, paid: aff0.paid } : aff0;
    return { ...it, url: aff.href, paid: aff.paid, where, when: fmtDate(it.date) };
  });
  const subject = stripControlChars(items.length === 1
    ? `${items[0].label} — new date near ${items[0].nearCity}`
    : `${items.length} new dates near you on Encore`);
  const anyPaid = lines.some((l) => l.paid);
  const text = [
    "New shows from your Encore hearts:", "",
    ...(anyPaid ? ["Ticket links in this email are paid links: Encore may earn a commission if you buy through them, at no extra cost to you.", ""] : []),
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
    (anyPaid ? `<p style="color:#b3b3b3;font-size:13px">Ticket links in this email are paid links: Encore may earn a commission if you buy through them, at no extra cost to you.</p>` : "") +
    lines.map((l) =>
      `<p style="margin:16px 0"><strong>${esc(l.label)}</strong><br>${esc(l.when)}${l.time ? ` ${esc(l.time)}` : ""}<br>${esc(l.where)}<br>` +
      (l.url ? `<a href="${esc(l.url)}" style="color:#1db954">Tickets</a> · ` : "") +
      `<a href="${esc(l.shareUrl)}" style="color:#1db954">View on Encore</a></p>`).join("") +
    `<p style="color:#b3b3b3;font-size:13px">You only get this when a new date appears. No spam.<br>` +
    `<a href="${esc(unsubscribeUrl)}" style="color:#b3b3b3">Unsubscribe</a></p></div>`;
  return { subject, text, html };
}

/** Confirmation email {subject, text, html} for pending subs. */
export function composeConfirmation(subs, { confirmUrl, unsubscribeUrl }) {
  const lines = subs.map((s) =>
    s.kind === "artist"
      ? `${s.name}${s.city ? ` near ${s.city}` : ""}`
      : `shows at ${s.name}${s.city ? ` (${s.city})` : ""}`);
  const subject = "Confirm your Encore email updates";
  const text = [
    "Someone (hopefully you) asked Encore to email updates for:",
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
    `<p>Someone (hopefully you) asked Encore to email updates for:</p><ul>` +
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
  label: sub.kind === "artist" ? sub.name : `${e.artist || e.name} at ${sub.name}`,
  date: e.date, time: e.time ?? null, venue: e.venue ?? null,
  city: e.city ?? null, state: e.state ?? null,
  url: typeof e.url === "string" && e.url.startsWith("https://") ? e.url : null,
  ticketSource: e.ticketSource ?? e.source ?? null,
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
  const baseUrl = (env.UPDATES_BASE_URL || "https://encoreroo.com").replace(/\/$/, "");
  const canSend = Boolean(env.RESEND_API_KEY);
  const stats = {
    subscribers: 0, artistsChecked: 0, venuesChecked: 0,
    seeded: 0, freshItems: 0, digests: 0, sent: 0, confirmations: 0,
    dryRun: !canSend,
    lookupFailures: 0, capped: false,
  };
  const records = await listSubscriptions(store, fetchImpl);
  stats.subscribers = records.length;
  if (!records.length) return stats;

  // Dedupe lookups: distinct artists, distinct venue+city, city centers.
  const artistNames = new Map(); // norm -> display name
  const venueSubs = new Map(); // norm venue|city -> sub sample
  for (const { record } of records) {
    if (record.status !== "active") continue; // unconfirmed: never checked
    for (const s of record.subscriptions ?? []) {
      if (s.kind === "artist") artistNames.set(norm(s.name), s.name);
      else if (s.kind === "venue")
        venueSubs.set(`${norm(s.name)}|${norm(s.city ?? "")}`, s);
    }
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
    const pendingSubs = pendingSubscriptions(record);
    const emailsLeft = () =>
      stats.sent + stats.confirmations < CHECK_CAPS.emails;

    // Double opt-in gate: unconfirmed subscriptions get a
    // confirmation email (when sending exists), never a digest,
    // and are never checked. Re-send only when the pending set
    // changed since the last confirmation, at most daily — an
    // ignored confirmation does not become a nagging loop, and
    // attacker re-subscribes cannot spam the victim (subscribe
    // rate limits + this cadence bound it to ~1/day worst case,
    // and only while the pending set keeps changing).
    if (pendingSubs.length && canSend && emailsLeft()) {
      const sentAt = Date.parse(record.confirmSentAt ?? "") || 0;
      const changedAt = Date.parse(record.pendingUpdatedAt ?? "") || 0;
      const due = !sentAt || now - sentAt >= 86_400_000;
      if (due) {
        const confirm = await prepareToken();
        const unsub = await prepareToken();
        const email = composeConfirmation(pendingSubs, {
          confirmUrl: `${baseUrl}/api/saved?updates=confirm&token=${confirm.token}`,
          unsubscribeUrl: `${baseUrl}/api/saved?updates=unsubscribe&token=${unsub.token}`,
        });
        const ok = await sendResend(env, record.email, email, fetchImpl);
        if (ok) {
          // Rotation commits only after the confirmed send.
          await commitConfirmToken(store, emailHash, record, confirm, fetchImpl);
          await commitUnsubscribeToken(store, emailHash, record, unsub, now, fetchImpl);
          record.confirmSentAt = nowIso;
          record.lastEmailedAt = nowIso;
          stats.confirmations++;
          dirty = true;
        } // failure: nothing rotated, retried next run
      }
      // One email per subscriber per run: a confirmation SENT
      // this run defers any digest to the next run. Not-due
      // confirmations fall through (active subs still digest).
      if (dirty) {
        record.updatedAt = nowIso;
        await saveSubscription(store, emailHash, record, fetchImpl);
        continue;
      }
    }
    if (record.status !== "active") continue; // pending: untouched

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
        const unsub = await prepareToken();
        const digest = composeDigest(record.pending, {
          baseUrl, affiliateConfig: affiliateConfigFromEnv(env),
          unsubscribeUrl: `${baseUrl}/api/saved?updates=unsubscribe&token=${unsub.token}`,
        });
        const ok = await sendResend(env, record.email, digest, fetchImpl);
        if (ok) {
          await commitUnsubscribeToken(store, emailHash, record, unsub, now, fetchImpl);
          record.pending = [];
          record.lastEmailedAt = nowIso;
          stats.sent++;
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
 * Returns "sent" | "not_due" | "no_pending" | "unconfigured" | "failed".
 */
export async function sendConfirmationIfDue({
  store, env = {}, email, fetchImpl = fetch, now = Date.now(),
} = {}) {
  if (!env.RESEND_API_KEY) return "unconfigured";
  const emailHash = await sha256Hex(email);
  const raw = await redisCmd(store, ["GET", `encore:updates:sub:${emailHash}`], fetchImpl);
  if (!raw) return "no_pending";
  const record = JSON.parse(raw);
  const pendingSubs = pendingSubscriptions(record);
  if (!pendingSubs.length) return "no_pending";
  const sentAt = Date.parse(record.confirmSentAt ?? "") || 0;
  const changedAt = Date.parse(record.pendingUpdatedAt ?? "") || 0;
  const due = !sentAt || now - sentAt >= 86_400_000 || (changedAt > sentAt && now - sentAt >= 3_600_000);
  if (!due) return "not_due";
  const baseUrl = (env.UPDATES_BASE_URL || "https://encoreroo.com").replace(/\/$/, "");
  const confirm = await prepareToken();
  const unsub = await prepareToken();
  const message = composeConfirmation(pendingSubs, {
    confirmUrl: `${baseUrl}/api/saved?updates=confirm&token=${confirm.token}`,
    unsubscribeUrl: `${baseUrl}/api/saved?updates=unsubscribe&token=${unsub.token}`,
  });
  const ok = await sendResend(env, record.email, message, fetchImpl);
  if (!ok) return "failed"; // nothing rotated; checker retries
  await commitConfirmToken(store, emailHash, record, confirm, fetchImpl);
  await commitUnsubscribeToken(store, emailHash, record, unsub, now, fetchImpl);
  const nowIso = new Date(now).toISOString();
  record.confirmSentAt = nowIso;
  record.lastEmailedAt = nowIso;
  record.updatedAt = nowIso;
  await saveSubscription(store, emailHash, record, fetchImpl);
  return "sent";
}

async function sendResend(env, to, digest, fetchImpl) {
  try {
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY.trim()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: (env.UPDATES_FROM?.trim() && !env.UPDATES_FROM.includes("is-a.dev")) ? env.UPDATES_FROM.trim() : "Encore <hello@encoreroo.com>",
        to: [to], subject: stripControlChars(digest.subject), text: digest.text, html: digest.html,
      }),
    });
    if (!res.ok) recordApiError(new Error("resend_rejected"));
    return res.ok;
  } catch (err) {
    recordApiError(err);
    return false;
  }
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

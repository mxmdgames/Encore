// Email updates subscriptions (heart-triggered signup).
//
// Storage: Upstash Redis REST (lib/shared-store.js). No env ->
// not configured -> API 503s honestly and the client never shows
// the prompt. Emails live ONLY in that store: never in git, never
// logged, never returned by any API.
//
// Double opt-in (security audit HIGH 1): a subscribe POST is
// unauthenticated, so it can never by itself cause email to an
// address. Records start status:"pending" with the requested
// subscriptions in pendingSubs; the daily checker sends a
// CONFIRMATION email first (never a digest), and only clicking
// its confirm link (POST, scanner-safe) flips the record to
// status:"active" and merges pendingSubs into subscriptions.
// New subscriptions for an already-active record likewise wait
// in pendingSubs until confirmed — an attacker who knows a
// victim's address cannot add subscriptions to it, and a victim
// enrolled from scratch receives at most a rate-limited
// confirmation email they can ignore (ignore = never emailed
// again; pending records are never digested or even checked).
//
// Record (key encore:updates:sub:<sha256(email)>):
//   { email, status:"pending"|"active", createdAt, updatedAt,
//     tokenHash, prevTokenHash, prevTokenExpiresAt,
//     confirmTokenHash, confirmSentAt, pendingUpdatedAt,
//     subscriptions:[confirmed], pendingSubs:[awaiting confirm] }
// Token indexes (hashes only at rest, 192-bit raw tokens):
//   encore:updates:tok:<sha256(token)>  -> emailHash (unsubscribe;
//     previous token stays indexed for a grace window after a
//     confirmed rotation so older emails' links keep working)
//   encore:updates:ctok:<sha256(token)> -> emailHash (confirm;
//     separate from the unsubscribe token, single-purpose)
// Legacy records (pre-double-opt-in) are status:"pending" with
// subscriptions populated and no pendingSubs: those subscriptions
// are treated as unconfirmed everywhere (confirmation lists them,
// checker never digests/checks them, confirm merges them).

import { redisCmd, storeFromEnv } from "./shared-store.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_SUBS = 100;
export const PREV_TOKEN_GRACE_MS = 30 * 24 * 3600_000;

export function normalizeEmail(raw) {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (email.length < 3 || email.length > 254 || !EMAIL_RE.test(email))
    return null;
  // Control chars can never be part of a deliverable address and
  // must never reach an email header.
  if (/[\u0000-\u001f\u007f]/.test(email)) return null;
  return email;
}

// Strip C0/C1-style control chars (CR/LF included) so artist /
// venue / city text can never inject email headers via a subject
// line, then collapse whitespace.
export const stripControlChars = (v) =>
  String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();

const cleanText = (v, max = 120) => {
  if (typeof v !== "string") return null;
  const cleaned = stripControlChars(v);
  return cleaned && cleaned.length <= max ? cleaned : null;
};

/** Validate a subscribe payload -> {email, subscriptions} | {error}. */
export function validateSubscribe(body) {
  if (!body || typeof body !== "object") return { error: "invalid body" };
  const email = normalizeEmail(body.email);
  if (!email) return { error: "invalid email" };
  const city = cleanText(body.city, 80);
  const state =
    typeof body.state === "string" && /^[A-Za-z]{2}$/.test(body.state.trim())
      ? body.state.trim().toUpperCase()
      : null;
  const subs = [];
  const artist = cleanText(body.artist);
  const venue = cleanText(body.venue);
  if (body.scope === "artist" || body.scope === "both") {
    if (!artist) return { error: "artist required" };
    subs.push({ kind: "artist", name: artist, city, state });
  }
  if (body.scope === "venue" || body.scope === "both") {
    if (!venue) return { error: "venue required" };
    subs.push({ kind: "venue", name: venue, city, state });
  }
  if (!subs.length) return { error: "scope required" };
  return { email, subscriptions: subs };
}

const subKey = (s) =>
  `${s.kind}:${s.name.toLowerCase()}:${(s.city ?? "").toLowerCase()}`;

/** Stable per-subscription key (welcome-pending tracking). */
export const subscriptionKey = subKey;

/** Merge new subscriptions into a list (dedupe, capped). */
export function mergeSubList(existing, subs, nowIso) {
  const map = new Map((existing ?? []).map((s) => [subKey(s), s]));
  for (const s of subs) {
    if (!map.has(subKey(s)) && map.size < MAX_SUBS)
      map.set(subKey(s), { ...s, addedAt: s.addedAt ?? nowIso });
  }
  return [...map.values()];
}

/** Merge new subscriptions into an existing record (dedupe). */
export function mergeSubscriptions(record, subs, nowIso) {
  return {
    ...record,
    subscriptions: mergeSubList(record.subscriptions, subs, nowIso),
    updatedAt: nowIso,
  };
}

/** Subscriptions awaiting confirmation (incl. legacy pending). */
export function pendingSubscriptions(record) {
  const pending = record?.pendingSubs ?? [];
  if (record?.status === "active") return pending;
  // Legacy pending: subscriptions were never confirmed.
  return mergeSubList(pending, record?.subscriptions ?? [], record?.updatedAt ?? "");
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(24)); // 192-bit
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const updatesStore = storeFromEnv;

const redis = redisCmd;
const subRecordKey = (emailHash) => `encore:updates:sub:${emailHash}`;
const tokenKey = (tokenHash) => `encore:updates:tok:${tokenHash}`;
const confirmKey = (tokenHash) => `encore:updates:ctok:${tokenHash}`;

/**
 * Subscribe (idempotent). New subs always land in pendingSubs —
 * for a fresh/pending record AND for an active one — until the
 * address owner confirms by email. Returns {created} for internal
 * use only; the route answers a constant {ok:true} (no oracle).
 */
export async function subscribe(store, { email, subscriptions }, fetchImpl) {
  const nowIso = new Date().toISOString();
  const emailHash = await sha256Hex(email);
  const raw = await redis(store, ["GET", subRecordKey(emailHash)], fetchImpl);
  let record = raw ? JSON.parse(raw) : null;
  const created = !record;
  if (!record) {
    const token = newToken();
    record = {
      email,
      status: "pending",
      createdAt: nowIso,
      updatedAt: nowIso,
      tokenHash: await sha256Hex(token),
      subscriptions: [],
      pendingSubs: [],
    };
    await redis(store, ["SET", tokenKey(record.tokenHash), emailHash], fetchImpl);
  }
  // Already-confirmed subs need no re-confirmation; everything
  // else waits in pendingSubs (legacy pending subs included).
  const confirmedKeys = new Set(
    (record.status === "active" ? record.subscriptions ?? [] : [])
      .map(subKey));
  const fresh = subscriptions.filter((s) => !confirmedKeys.has(subKey(s)));
  const before = pendingSubscriptions(record).length;
  record.pendingSubs = mergeSubList(
    pendingSubscriptions(record), fresh, nowIso);
  if (record.status !== "active") record.subscriptions = [];
  if (record.pendingSubs.length !== before || created)
    record.pendingUpdatedAt = nowIso;
  record.updatedAt = nowIso;
  await redis(store, ["SET", subRecordKey(emailHash), JSON.stringify(record)], fetchImpl);
  return { created };
}

/**
 * Confirm by token: activate + merge pendingSubs. The confirm
 * index is consumed. Unknown/expired token -> {confirmed:false}
 * (same answer whether it never existed or was already used).
 */
export async function confirmSubscription(store, token, fetchImpl) {
  if (typeof token !== "string" || !/^[a-f0-9]{32,}$/.test(token))
    return { confirmed: false };
  const tokenHash = await sha256Hex(token);
  const emailHash = await redis(store, ["GET", confirmKey(tokenHash)], fetchImpl);
  if (!emailHash) return { confirmed: false };
  const raw = await redis(store, ["GET", subRecordKey(emailHash)], fetchImpl);
  if (!raw) {
    await redis(store, ["DEL", confirmKey(tokenHash)], fetchImpl);
    return { confirmed: false };
  }
  const record = JSON.parse(raw);
  const nowIso = new Date().toISOString();
  const already = new Set(
    (record.status === "active" ? record.subscriptions ?? [] : []).map(subKey));
  const newly = pendingSubscriptions(record)
    .filter((s) => !already.has(subKey(s)));
  record.subscriptions = mergeSubList(
    record.status === "active" ? record.subscriptions ?? [] : [],
    pendingSubscriptions(record), nowIso);
  record.pendingSubs = [];
  record.status = "active";
  record.confirmedAt = nowIso;
  record.confirmTokenHash = null;
  // Immediate update (2026-12-21): newly confirmed subs get a
  // welcome email with their current upcoming dates right away
  // (sendWelcomeUpdate in lib/updates-check.js). Flagged here so
  // a failed immediate send retries in the daily checker instead
  // of seeding silently; cleared only after a confirmed send.
  if (newly.length)
    record.welcomePending = [...new Set([
      ...(record.welcomePending ?? []), ...newly.map(subKey)])];
  record.updatedAt = nowIso;
  await redis(store, ["DEL", confirmKey(tokenHash)], fetchImpl);
  await redis(store, ["SET", subRecordKey(emailHash), JSON.stringify(record)], fetchImpl);
  return { confirmed: true, emailHash, newlyConfirmed: newly.length };
}

/** Unsubscribe by token: deletes record + every token index. */
export async function unsubscribe(store, token, fetchImpl) {
  if (typeof token !== "string" || !/^[a-f0-9]{32,}$/.test(token))
    return { removed: false };
  const tokenHash = await sha256Hex(token);
  const emailHash = await redis(store, ["GET", tokenKey(tokenHash)], fetchImpl);
  if (!emailHash) return { removed: false };
  const raw = await redis(store, ["GET", subRecordKey(emailHash)], fetchImpl);
  const keys = [subRecordKey(emailHash), tokenKey(tokenHash)];
  if (raw) {
    try {
      const record = JSON.parse(raw);
      if (record.tokenHash) keys.push(tokenKey(record.tokenHash));
      if (record.prevTokenHash) keys.push(tokenKey(record.prevTokenHash));
      if (record.confirmTokenHash) keys.push(confirmKey(record.confirmTokenHash));
    } catch { /* corrupt record: delete what we can address */ }
  }
  await redis(store, ["DEL", ...new Set(keys)], fetchImpl);
  return { removed: true };
}

/** Raw Redis command (checker use). */
export { redisCmd };

/** All subscription records: [{emailHash, record}] via SCAN. */
export async function listSubscriptions(store, fetchImpl) {
  const out = [];
  let cursor = "0";
  do {
    const [next, keys] = await redis(
      store, ["SCAN", cursor, "MATCH", "encore:updates:sub:*", "COUNT", "100"], fetchImpl);
    cursor = String(next);
    for (const key of keys ?? []) {
      const raw = await redis(store, ["GET", key], fetchImpl);
      if (!raw) continue;
      try {
        out.push({ emailHash: key.slice("encore:updates:sub:".length), record: JSON.parse(raw) });
      } catch { /* corrupt record skipped, never fatal */ }
    }
  } while (cursor !== "0" && out.length < 5000);
  return out;
}

export async function saveSubscription(store, emailHash, record, fetchImpl) {
  await redis(store, ["SET", subRecordKey(emailHash), JSON.stringify(record)], fetchImpl);
}

/**
 * Token rotation, split prepare/commit so rotation happens only
 * AFTER a confirmed send: prepare mints a raw token for the email
 * body without touching the store; commit (post-send) indexes it
 * and demotes the old unsubscribe token to a grace-window prev
 * (older emails' unsubscribe links keep working). A failed send
 * discards the prepared token — nothing was rotated.
 */
export async function prepareToken() {
  const token = newToken();
  return { token, tokenHash: await sha256Hex(token) };
}

export async function commitUnsubscribeToken(store, emailHash, record, prepared, nowMs, fetchImpl) {
  const prev = record.tokenHash;
  const oldPrev = record.prevTokenHash;
  await redis(store, ["SET", tokenKey(prepared.tokenHash), emailHash], fetchImpl);
  record.prevTokenHash = prev ?? null;
  record.prevTokenExpiresAt = prev ? nowMs + PREV_TOKEN_GRACE_MS : null;
  record.tokenHash = prepared.tokenHash;
  if (oldPrev && oldPrev !== prev)
    await redis(store, ["DEL", tokenKey(oldPrev)], fetchImpl).catch(() => {});
}

export async function commitConfirmToken(store, emailHash, record, prepared, fetchImpl) {
  const old = record.confirmTokenHash;
  await redis(store, ["SET", confirmKey(prepared.tokenHash), emailHash], fetchImpl);
  record.confirmTokenHash = prepared.tokenHash;
  if (old && old !== prepared.tokenHash)
    await redis(store, ["DEL", confirmKey(old)], fetchImpl).catch(() => {});
}

/** Rotate unsubscribe token immediately (kept for compatibility;
 *  checker uses prepare/commit around the actual send). */
export async function rotateToken(store, emailHash, record, fetchImpl) {
  const prepared = await prepareToken();
  await commitUnsubscribeToken(store, emailHash, record, prepared, Date.now(), fetchImpl);
  return prepared.token;
}

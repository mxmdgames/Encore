// Email updates subscriptions (heart-triggered signup).
//
// Storage: Upstash Redis REST (the store Vercel Marketplace
// provisions as "KV"/Upstash free tier). Env names accepted:
// UPSTASH_REDIS_REST_URL/TOKEN (Upstash direct) or
// KV_REST_API_URL/TOKEN (Vercel Marketplace integration injects
// these). No env -> not configured -> API 503s honestly and the
// client never shows the prompt. Emails live ONLY in that store:
// never in git, never logged, never returned by any API.
//
// Record (key encore:updates:sub:<sha256(email)>):
//   { email, status:"pending", createdAt, updatedAt,
//     tokenHash, subscriptions:[{kind:"artist"|"venue", name,
//     city, state, addedAt}] }
// Token index (encore:updates:tok:<sha256(token)> -> emailHash)
// powers the unsubscribe link; only hashes are stored for tokens.
//
// status stays "pending" until a sending route exists (Resend
// free tier needs a verified domain — encore.is-a.dev pending).
// A future digest cron reads records, checks artist schedules via
// the existing Songkick schedule route, and emails only NEW dates
// near the subscription city; venue subs check that city's pool.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_SUBS = 100;

export function normalizeEmail(raw) {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (email.length < 3 || email.length > 254 || !EMAIL_RE.test(email))
    return null;
  return email;
}

const cleanText = (v, max = 120) =>
  typeof v === "string" && v.trim() && v.trim().length <= max
    ? v.trim()
    : null;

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

/** Merge new subscriptions into an existing record (dedupe). */
export function mergeSubscriptions(record, subs, nowIso) {
  const existing = new Map((record.subscriptions ?? []).map((s) => [subKey(s), s]));
  for (const s of subs) {
    if (!existing.has(subKey(s)) && existing.size < MAX_SUBS)
      existing.set(subKey(s), { ...s, addedAt: nowIso });
  }
  return { ...record, subscriptions: [...existing.values()], updatedAt: nowIso };
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function updatesStore(env) {
  const url = env?.UPSTASH_REDIS_REST_URL || env?.KV_REST_API_URL;
  const token = env?.UPSTASH_REDIS_REST_TOKEN || env?.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  return { url: url.replace(/\/$/, ""), token };
}

async function redis(store, command, fetchImpl = fetch) {
  const res = await fetchImpl(store.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${store.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  if (!res.ok) throw new Error(`store ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error("store error");
  return data.result;
}

const subRecordKey = (emailHash) => `encore:updates:sub:${emailHash}`;
const tokenKey = (tokenHash) => `encore:updates:tok:${tokenHash}`;

/** Subscribe (idempotent merge). Returns {created, count}. */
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
    };
    await redis(store, ["SET", tokenKey(record.tokenHash), emailHash], fetchImpl);
  }
  record = mergeSubscriptions(record, subscriptions, nowIso);
  await redis(store, ["SET", subRecordKey(emailHash), JSON.stringify(record)], fetchImpl);
  return { created, count: record.subscriptions.length };
}

/** Unsubscribe by token: deletes record + token index. */
export async function unsubscribe(store, token, fetchImpl) {
  if (typeof token !== "string" || !/^[a-f0-9]{32,}$/.test(token))
    return { removed: false };
  const tokenHash = await sha256Hex(token);
  const emailHash = await redis(store, ["GET", tokenKey(tokenHash)], fetchImpl);
  if (!emailHash) return { removed: false };
  await redis(store, ["DEL", subRecordKey(emailHash), tokenKey(tokenHash)], fetchImpl);
  return { removed: true };
}

/** Raw Redis command (checker use). */
export const redisCmd = redis;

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

/** Rotate unsubscribe token; returns the new raw token (email only). */
export async function rotateToken(store, emailHash, record, fetchImpl) {
  const token = newToken();
  const tokenHash = await sha256Hex(token);
  if (record.tokenHash)
    await redis(store, ["DEL", tokenKey(record.tokenHash)], fetchImpl);
  await redis(store, ["SET", tokenKey(tokenHash), emailHash], fetchImpl);
  record.tokenHash = tokenHash;
  return token;
}

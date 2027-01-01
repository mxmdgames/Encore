// Secure server-side venue outreach (2026-12-21).
//
// Rides POST /api/saved?updates=admin-outreach (12-function cap).
// Admin bearer token only (same gate as admin-stats). The caller
// supplies ONLY a recipientId from the allowlisted ledger below:
// no arbitrary recipient, subject, or body can ever be sent, so a
// leaked admin token still cannot turn this into a spam cannon.
// Resend key comes from Vercel env only, never returned/logged.
// Guards: kill switch ENCORE_OUTREACH=off, max 5 sends per
// Phoenix day (Redis counter, reserved before send), one send
// per recipient ever (sent marker), permanent opt-out suppression
// (signed link in every email + List-Unsubscribe one-click),
// audit list of every attempt outcome. From/reply-to are the
// verified hello@encoreroo.com identity.
import { adminGate } from "./admin-stats.js";
import { json } from "./http.js";
import { redisCmd } from "./shared-store.js";
import { phoenixDay } from "./usage-meter.js";

export const OUTREACH_DAILY_CAP = 5;
export const OUTREACH_AUDIT_KEY = "encore:outreach:audit";
const SENT_KEY = (id) => `encore:outreach:sent:${id}`;
const OPTOUT_KEY = (id) => `encore:outreach:optout:${id}`;
const DAY_KEY = (day) => `encore:outreach:day:${day}`;

export const outreachOff = (env) =>
  String(env?.ENCORE_OUTREACH ?? "").trim().toLowerCase() === "off";

// Allowlisted ledger: public official/directory contacts only,
// never guessed. Adding a venue = adding a row after contact
// verification; template kind picks the server-composed copy.
export const OUTREACH_RECIPIENTS = Object.freeze({
  "psyko-steve-presents": { venue: "Psyko Steve Presents (Rebel Lounge, Valley Bar, Crescent Ballroom)", city: "Phoenix", state: "AZ", email: "PsykoSteve@PsykoSteve.com", kind: "promoter" },
  "yucca-tap-room": { venue: "Yucca Tap Room", city: "Tempe", state: "AZ", email: "admin@yuccatap.com", kind: "thankyou" },
  "time-out-lounge": { venue: "Time Out Lounge", city: "Tempe", state: "AZ", email: "tempe.timeout@gmail.com", kind: "nofeed" },
  "pho-cao": { venue: "Pho Cao", city: "Scottsdale", state: "AZ", email: "phocaokitchen@gmail.com", kind: "nofeed" },
  "the-van-buren": { venue: "The Van Buren", city: "Phoenix", state: "AZ", email: "info@thevanburenphx.com", kind: "nofeed" },
  "portal-louisville": { venue: "Portal", city: "Louisville", state: "KY", email: "music@portal-louisville.com", kind: "nofeed" },
  "kaiju": { venue: "Kaiju", city: "Louisville", state: "KY", email: "office@kaijubar.com", kind: "nofeed" },
  "galaxie": { venue: "Galaxie", city: "Louisville", state: "KY", email: "office@galaxiebar.com", kind: "nofeed" },
  "fox-den": { venue: "The Fox Den", city: "Louisville", state: "KY", email: "thefoxdenbilliards@gmail.com", kind: "nofeed" },
  "bremen-cafe": { venue: "Bremen Cafe", city: "Milwaukee", state: "WI", email: "booking@bremencafe.com", kind: "nofeed" },
  "zebulon": { venue: "Zebulon", city: "Los Angeles", state: "CA", email: "booking@zebulon.la", kind: "nofeed" },
  "comet-ping-pong": { venue: "Comet Ping Pong", city: "Washington", state: "DC", email: "cometpingpong@gmail.com", kind: "nofeed" },
  "kilowatt": { venue: "Kilowatt", city: "San Francisco", state: "CA", email: "kilowatt@kilowattbar.com", kind: "nofeed" },
  "off-broadway": { venue: "Off Broadway", city: "St. Louis", state: "MO", email: "offbroadwaystlbooking@gmail.com", kind: "nofeed" },
  "mutiny-comics": { venue: "Mutiny Comics & Coffee", city: "Englewood", state: "CO", email: "booking@mutinycomics.com", kind: "nofeed" },
  "exit-in": { venue: "Exit/In", city: "Nashville", state: "TN", email: "info@exitin.com", kind: "nofeed" },
  "recordbar": { venue: "recordBar", city: "Kansas City", state: "MO", email: "booking@therecordbar.com", kind: "nofeed" },
  "the-senate": { venue: "The Senate", city: "Columbia", state: "SC", email: "info@thesenatecolumbia.com", kind: "nofeed" },
  "minglewood-hall": { venue: "Minglewood Hall", city: "Memphis", state: "TN", email: "info@minglewoodhallmemphis.com", kind: "nofeed" },
  "music-farm": { venue: "Music Farm", city: "Charleston", state: "SC", email: "info@musicfarm.com", kind: "nofeed" },
  "marathon-music-works": { venue: "Marathon Music Works", city: "Nashville", state: "TN", email: "info@marathonmusicworks.com", kind: "nofeed" },
  "cannery-hall": { venue: "Cannery Hall", city: "Nashville", state: "TN", email: "info@canneryhall.com", kind: "nofeed" },
  "bluebird-cafe": { venue: "Bluebird Cafe", city: "Nashville", state: "TN", email: "info@bluebirdcafe.com", kind: "nofeed" },
  "basement-east": { venue: "The Basement East (and The Basement)", city: "Nashville", state: "TN", email: "thebasement615@gmail.com", kind: "nofeed" },
  "eastside-bowl": { venue: "Eastside Bowl", city: "Nashville", state: "TN", email: "venue@eastsidebowl.com", kind: "nofeed" },
  "mill-and-mine": { venue: "The Mill & Mine", city: "Knoxville", state: "TN", email: "info@themillandmine.com", kind: "nofeed" },
  "victory-north": { venue: "Victory North", city: "Savannah", state: "GA", email: "info@victorynorthsavannah.com", kind: "nofeed" },
  "the-burl": { venue: "The Burl", city: "Lexington", state: "KY", email: "info@theburlky.com", kind: "nofeed" },
  "woolys": { venue: "Wooly's", city: "Des Moines", state: "IA", email: "boxoffice@woolysdm.com", kind: "nofeed" },
  "lowbrow-palace": { venue: "Lowbrow Palace", city: "El Paso", state: "TX", email: "info@lowbrowpalace.com", kind: "nofeed" },
  "the-5-spot": { venue: "The 5 Spot", city: "Nashville", state: "TN", email: "booking@the5spotnashville.com", kind: "nofeed" },
  "motorco": { venue: "Motorco Music Hall", city: "Durham", state: "NC", email: "info@motorcomusic.com", kind: "nofeed" },
  "snug-harbor": { venue: "Snug Harbor", city: "Charlotte", state: "NC", email: "info@snugrock.com", kind: "nofeed" },
  "pinhook": { venue: "The Pinhook", city: "Durham", state: "NC", email: "info@thepinhook.com", kind: "nofeed" },
  "high-noon-saloon": { venue: "High Noon Saloon", city: "Madison", state: "WI", email: "info@high-noon.com", kind: "nofeed" },
  "kings-raleigh": { venue: "Kings", city: "Raleigh", state: "NC", email: "booking@kingsraleigh.com", kind: "nofeed" },
  "the-camel": { venue: "The Camel", city: "Richmond", state: "VA", email: "info@thecamel.org", kind: "nofeed" },
  "the-signal": { venue: "The Signal", city: "Chattanooga", state: "TN", email: "info@thesignaltn.com", kind: "nofeed" },
  "fleetwoods": { venue: "Fleetwood's", city: "Asheville", state: "NC", email: "fleetwoodsonhaywood@gmail.com", kind: "nofeed" },
  "the-ramkat": { venue: "The Ramkat", city: "Winston-Salem", state: "NC", email: "info@theramkat.com", kind: "nofeed" },
  "first-avenue": { venue: "First Avenue & 7th St Entry", city: "Minneapolis", state: "MN", email: "info@first-avenue.com", kind: "nofeed" },
  "beachland-ballroom": { venue: "Beachland Ballroom & Tavern", city: "Cleveland", state: "OH", email: "marketing@beachlandballroom.com", kind: "nofeed" },
  "mahalls": { venue: "Mahall's", city: "Lakewood", state: "OH", email: "info@mahalls20lanes.com", kind: "nofeed" },
  "ace-of-cups": { venue: "Ace of Cups", city: "Columbus", state: "OH", email: "info@aceofcupsbar.com", kind: "nofeed" },
  "el-club": { venue: "El Club", city: "Detroit", state: "MI", email: "info@elclubdetroit.com", kind: "nofeed" },
  "hideaway-roadhouse": { venue: "The Hideaway Grill & Cave Creek Roadhouse", city: "Cave Creek", state: "AZ", email: "info@hideaway-usa.com", kind: "nofeed" },
});

const cleanSecret = (v) => {
  const s = String(v ?? "").trim();
  const tokens = s.match(/re_[A-Za-z0-9_-]{8,}/g);
  return tokens?.length ? tokens.sort((a, b) => b.length - a.length)[0] : "";
};

async function hmacHex(key, msg) {
  const k = await crypto.subtle.importKey("raw",
    new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" },
    false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k,
    new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Signed opt-out token for a recipientId (admin token is the key). */
export async function optOutToken(env, recipientId) {
  const key = String(env?.ENCORE_ADMIN_TOKEN ?? "").trim();
  if (key.length < 32) return null;
  return (await hmacHex(key, `outreach-optout:${recipientId}`)).slice(0, 40);
}

export async function verifyOptOutToken(env, recipientId, token) {
  const expected = await optOutToken(env, recipientId);
  if (!expected || typeof token !== "string") return false;
  let diff = expected.length ^ token.length;
  for (let i = 0; i < Math.min(expected.length, token.length); i++)
    diff |= expected.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0;
}

/** Server-composed copy per template kind. Pure. */
export function composeOutreach(recipient, optOutUrl) {
  const foot = `\n\nThanks,\nKim\nEncore, encoreroo.com\nMusic by the people for the people\n\nNot useful? Reply no, or opt out here and I will not email again: ${optOutUrl}`;
  if (recipient.kind === "promoter") return {
    subject: "Rebel, Valley Bar and Crescent on Encore",
    text: `Hi Steve,\n\nI'm Kim, Phoenix local, I built Encore (encoreroo.com), where every concert listing has a play button so people hear the lineup before buying. Your rooms already show up there, and fans can heart a venue to get an email when you announce something new.\n\nThree offers, no cost to try:\n\n1. Calendar wiring. Encore can read each room's own calendar directly, so new shows populate at runtime with your ticket links. Nobody on your team updates another site.\n2. A free labeled featured placement pilot for the three rooms, with click numbers shared back to you.\n3. Verified submit at encoreroo.com/submit for door shows and locals bills. Submissions are reviewed, verified venues get a badge, nothing auto-publishes.\n\nOpen to 15 minutes this week? I'll show exactly how each room looks and fix anything off same day.${foot}`,
  };
  if (recipient.kind === "thankyou") return {
    subject: "Your calendar is already live on Encore, thank you",
    text: `Hi Yucca team,\n\nI'm Kim, local, I built Encore at encoreroo.com, a site where every concert listing has a play button so people hear the bands before deciding to go.\n\nGood news first: Yucca is already wired in. Encore reads your own calendar directly, so your nightly shows, open mic included, appear on their own and update when your calendar does. Nobody has to send me listings. When Phoenix folks pointed out the DIY rooms we were missing, Yucca was the example of how it should work, so thank you for posting a real calendar.\n\nTwo offers from there:\n\n1. A free labeled featured placement pilot for Yucca, since you are the template room.\n2. Claim and verify Yucca at encoreroo.com/submit, so if a show ever needs a correction, your team controls it. Submissions are reviewed, nothing auto-publishes.\n\nIf anything on Encore looks wrong for Yucca, tell me and I'll fix it same day.${foot}`,
  };
  return {
    subject: `${recipient.venue} shows on Encore, can we wire your calendar?`,
    text: `Hi ${recipient.venue} team,\n\nI'm Kim with Encore (encoreroo.com), concert listings with a play button on every show, so people hear the lineup before they buy. We could not find a structured calendar for ${recipient.venue}, so your ${recipient.city} shows may be missing from the site, and that is exactly the gap I am trying to close.\n\nIf you send me your calendar page, I'll wire Encore to read it at runtime, so new shows appear on their own with your links. No calendar? Claim the room at encoreroo.com/submit: verified submissions, reviewed before publishing, verified badge on your shows. There is also a free labeled featured placement pilot for partner rooms, with click numbers shared back.\n\nTwo more ways your shows reach people: Songkick is free for artists to list their dates, and Encore reads Songkick by city, so bands who list there show up on Encore on their own, here and everywhere else they play. And if one of your shows is ever missing from Encore, send it to us at encoreroo.com/submit and we will get it listed, reviewed and verified first.\n\nHappy to show you how ${recipient.venue} looks on Encore today and fix anything off same day.${foot}`,
  };
}

const err = (status, code, message) => json(
  { error: { code, message } },
  { status, cache: "no-store", headers: { Vary: "Authorization" } });

async function audit(store, entry, fetchImpl) {
  await redisCmd(store, ["LPUSH", OUTREACH_AUDIT_KEY,
    JSON.stringify(entry)], fetchImpl).catch(() => {});
  await redisCmd(store, ["LTRIM", OUTREACH_AUDIT_KEY, "0", "999"],
    fetchImpl).catch(() => {});
}

/**
 * POST ?updates=admin-outreach {recipientId}
 * -> {ok, recipientId, venue, dayCount} | uniform 401 | 4xx guard.
 */
export async function handleAdminOutreach({
  request, env = {}, fetchImpl = fetch, nowMs = Date.now(), body,
} = {}) {
  const { store, error } = await adminGate(
    { request, env, fetchImpl, nowMs, scope: "admin-outreach" });
  if (error) return error;
  if (outreachOff(env)) return err(503, "outreach_off", "Outreach is paused");
  const recipientId = typeof body?.recipientId === "string"
    ? body.recipientId.trim() : "";
  const recipient = OUTREACH_RECIPIENTS[recipientId];
  if (!recipient) return err(400, "unknown_recipient",
    "recipientId is not in the allowlisted ledger");
  const apiKey = cleanSecret(env.RESEND_API_KEY);
  if (!apiKey) return err(503, "sending_unconfigured", "Sending is not configured");
  const at = new Date(nowMs).toISOString();
  try {
    if (await redisCmd(store, ["GET", OPTOUT_KEY(recipientId)], fetchImpl))
      return err(409, "opted_out", "Recipient has opted out");
    if (await redisCmd(store, ["GET", SENT_KEY(recipientId)], fetchImpl))
      return err(409, "already_sent", "Recipient was already emailed");
    // Reserve against the daily cap before sending; a failed send
    // releases the slot, a successful one keeps it.
    const day = phoenixDay(nowMs);
    const dayCount = Number(await redisCmd(store,
      ["INCR", DAY_KEY(day)], fetchImpl)) || 0;
    await redisCmd(store, ["EXPIRE", DAY_KEY(day), "172800"], fetchImpl)
      .catch(() => {});
    if (dayCount > OUTREACH_DAILY_CAP) {
      await redisCmd(store, ["DECR", DAY_KEY(day)], fetchImpl).catch(() => {});
      return err(429, "daily_cap", `Daily outreach cap (${OUTREACH_DAILY_CAP}) reached`);
    }
    const token = await optOutToken(env, recipientId);
    const base = (env.UPDATES_BASE_URL || "https://encoreroo.com").replace(/\/$/, "");
    const optOutUrl = `${base}/api/saved?updates=outreach-optout&id=${recipientId}&token=${token}`;
    const message = composeOutreach(recipient, optOutUrl);
    let result;
    try {
      const res = await fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "User-Agent": "Encore/1.0 (+https://encoreroo.com)",
          "Idempotency-Key": `outreach-${recipientId}-${day}`,
        },
        body: JSON.stringify({
          from: "Encore <hello@encoreroo.com>",
          reply_to: "hello@encoreroo.com",
          to: [recipient.email],
          subject: message.subject,
          text: message.text,
          headers: {
            "List-Unsubscribe": `<${optOutUrl}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
          // Resend tags for delivery/bounce slicing by lane
          // and recipient (recipientId is a venue slug, not
          // personal data).
          tags: [
            { name: "kind", value: "venue-outreach" },
            { name: "recipient", value: recipientId },
          ],
        }),
      });
      let providerId = null, errorName = null;
      const data = await res.json().catch(() => null);
      if (res.ok && typeof data?.id === "string") providerId = data.id;
      if (!res.ok && typeof data?.name === "string")
        errorName = data.name.replace(/[^a-z0-9_]/gi, "").slice(0, 48) || null;
      result = { ok: res.ok, status: res.status, providerId, errorName };
    } catch {
      result = { ok: false, status: 0, providerId: null, errorName: "fetch_failed" };
    }
    if (!result.ok) {
      await redisCmd(store, ["DECR", DAY_KEY(day)], fetchImpl).catch(() => {});
      await audit(store, { at, recipientId, venue: recipient.venue,
        outcome: "failed", status: result.status,
        errorName: result.errorName }, fetchImpl);
      return err(502, "send_failed", "Send failed; see audit log");
    }
    await redisCmd(store, ["SET", SENT_KEY(recipientId),
      JSON.stringify({ at, providerId: result.providerId })], fetchImpl);
    await audit(store, { at, recipientId, venue: recipient.venue,
      outcome: "sent", status: result.status,
      providerId: result.providerId, dayCount }, fetchImpl);
    return json({ ok: true, recipientId, venue: recipient.venue,
      dayCount, dailyCap: OUTREACH_DAILY_CAP },
      { cache: "no-store", headers: { Vary: "Authorization" } });
  } catch {
    return err(503, "store_unavailable", "Outreach unavailable");
  }
}

/**
 * Allowlisted recipients with a permanent opt-out on file, for
 * the admin queue payload. One batched MGET pass over every
 * recipient's opt-out key; returns {recipientId, venue, city}
 * rows in allowlist order. Throws on store error (callers
 * degrade).
 */
export async function listOutreachOptOuts(store, fetchImpl = fetch) {
  const ids = Object.keys(OUTREACH_RECIPIENTS);
  if (!ids.length) return [];
  const values = await redisCmd(store,
    ["MGET", ...ids.map((id) => OPTOUT_KEY(id))], fetchImpl);
  const out = [];
  ids.forEach((id, i) => {
    if (values?.[i]) out.push({
      recipientId: id,
      venue: OUTREACH_RECIPIENTS[id].venue,
      city: OUTREACH_RECIPIENTS[id].city,
    });
  });
  return out;
}

/** Record a permanent opt-out from a signed link. -> boolean */
export async function recordOutreachOptOut({ env = {}, store, fetchImpl = fetch, id, token, nowMs = Date.now() }) {
  if (!OUTREACH_RECIPIENTS[id]) return false;
  if (!(await verifyOptOutToken(env, id, token))) return false;
  await redisCmd(store, ["SET", OPTOUT_KEY(id),
    new Date(nowMs).toISOString()], fetchImpl);
  await audit(store, { at: new Date(nowMs).toISOString(),
    recipientId: id, venue: OUTREACH_RECIPIENTS[id].venue,
    outcome: "opted_out" }, fetchImpl);
  return true;
}

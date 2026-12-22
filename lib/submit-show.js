// Submit-a-show (venue-calendar coverage phase 1, 2026-12-21).
//
// Rooms with no structured calendar (The Blooze Bar, Time Out
// Lounge, Pho Cao class) self-feed through this path: a venue or
// promoter submits name/venue/date/link/contact, the submission is
// stored for review, and NOTHING auto-publishes in phase 1. Contact
// info is stored server-side only and never returned by any public
// endpoint or rendered on the site.
//
// Spam guards: same-site + JSON only (route), per-IP window limit
// (route), honeypot field, strict field validation, https-only
// links, no HTML/control characters, bounded list length.

import { redisCmd } from "./shared-store.js";
import { canonicalVenueName } from "./venue-calendars.js";
import { httpsUrl, newId } from "./venue-verify.js";

export const SUBMISSIONS_KEY = "encore:submissions:pending";
export const SUBMISSIONS_CAP = 500;

const clean = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return t && t.length <= max && !/[<>]/.test(t) ? t : null;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Validate a submission payload.
 * -> { submission } | { error } | { honeypot: true }
 */
export function validateSubmission(body, nowMs = Date.now()) {
  if (!body || typeof body !== "object") return { error: "invalid body" };
  // Honeypot: real humans never fill the hidden "website" field.
  if (typeof body.website === "string" && body.website.trim())
    return { honeypot: true };
  const artist = clean(body.artist, 120);
  const venueRaw = clean(body.venue, 120);
  const city = clean(body.city, 80);
  const state = typeof body.state === "string" &&
    /^[A-Za-z]{2}$/.test(body.state.trim())
    ? body.state.trim().toUpperCase() : null;
  const date = typeof body.date === "string" && DATE_RE.test(body.date)
    ? body.date : null;
  const time = body.time == null || body.time === "" ? null
    : typeof body.time === "string" && TIME_RE.test(body.time) ? body.time : undefined;
  const contact = clean(body.contact, 254);
  let link = null;
  if (body.link != null && body.link !== "") {
    try {
      const u = new URL(String(body.link));
      if (u.protocol !== "https:" || u.username || u.password) throw new Error();
      link = u.href.slice(0, 1000);
    } catch { return { error: "link must be an https URL" }; }
  }
  if (!artist) return { error: "artist or show name required" };
  if (!venueRaw) return { error: "venue required" };
  if (!city || !state) return { error: "city and state required" };
  if (!date) return { error: "date must be YYYY-MM-DD" };
  const dateMs = Date.parse(`${date}T12:00:00Z`);
  if (!Number.isFinite(dateMs) || dateMs < nowMs - 86_400_000 ||
      dateMs > nowMs + 366 * 86_400_000)
    return { error: "date must be within the next year" };
  if (time === undefined) return { error: "time must be HH:MM" };
  if (!contact || !EMAIL_RE.test(contact))
    return { error: "a contact email is required so we can verify the show" };
  // Optional venue-claim proof fields (lib/venue-verify.js scores
  // them; absent proof just means a lower tier, never a refusal).
  const officialSite = httpsUrl(body.officialSite);
  if (officialSite === undefined) return { error: "official site must be an https URL" };
  const calendarUrl = httpsUrl(body.calendarUrl);
  if (calendarUrl === undefined) return { error: "calendar URL must be an https URL" };
  return {
    submission: {
      id: newId("show"),
      artist,
      venue: canonicalVenueName(venueRaw),
      city, state, date, time, link,
      contact, // server-side only, never public
      officialSite, calendarUrl,
      claimId: typeof body.claimId === "string" &&
        /^claim_[a-z0-9]{8,32}$/.test(body.claimId) ? body.claimId : null,
      status: "pending-review",
      submittedAt: new Date(nowMs).toISOString(),
    },
  };
}

/** Validate a venue claim (no show attached). */
export function validateClaim(body, nowMs = Date.now()) {
  if (!body || typeof body !== "object") return { error: "invalid body" };
  if (typeof body.website === "string" && body.website.trim())
    return { honeypot: true };
  const venueRaw = clean(body.venue, 120);
  const city = clean(body.city, 80);
  const state = typeof body.state === "string" &&
    /^[A-Za-z]{2}$/.test(body.state.trim())
    ? body.state.trim().toUpperCase() : null;
  const contactEmail = clean(body.contactEmail ?? body.contact, 254);
  const officialSite = httpsUrl(body.officialSite);
  const calendarUrl = httpsUrl(body.calendarUrl);
  if (!venueRaw) return { error: "venue required" };
  if (!city || !state) return { error: "city and state required" };
  if (!contactEmail || !EMAIL_RE.test(contactEmail))
    return { error: "a contact email is required" };
  if (!officialSite) return { error: "official venue website (https) required" };
  if (calendarUrl === undefined) return { error: "calendar URL must be an https URL" };
  return {
    claim: {
      id: newId("claim"),
      venue: canonicalVenueName(venueRaw),
      city, state, contactEmail, // server-side only
      officialSite, calendarUrl,
      status: "pending-review",
      submittedAt: new Date(nowMs).toISOString(),
    },
  };
}

/** Store for review (bounded list, newest first). Never publishes. */
export async function storeSubmission(store, submission, fetchImpl = fetch) {
  await redisCmd(store,
    ["LPUSH", SUBMISSIONS_KEY, JSON.stringify(submission)], fetchImpl);
  await redisCmd(store,
    ["LTRIM", SUBMISSIONS_KEY, 0, SUBMISSIONS_CAP - 1], fetchImpl);
  return { stored: true };
}

/** Pending submission count for the admin watchlist (count only). */
export async function pendingSubmissionCount(store, fetchImpl = fetch) {
  try {
    const n = await redisCmd(store, ["LLEN", SUBMISSIONS_KEY], fetchImpl);
    return Number.isFinite(Number(n)) ? Number(n) : 0;
  } catch { return 0; }
}

// Encore — hosted frontend (Cloudflare Pages + Vite).
// Copied from the original client/src/App.tsx at the recorded freeze point.
// Adaptations ONLY: @hatch/space-sdk/fields macro + server Actions type
// import removed, the two {...FIELDS.*} spreads replaced with explicit
// input props, and ./api now resolves to the hosting shim (src/api.ts).
// Everything else is byte-identical to the frozen copy — re-diff before
// deploy, the artifact source is live and keeps moving.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
CalendarDays,
ChevronDown,
Code2,
ChevronLeft,
ChevronRight,
Disc3,
ExternalLink,
Facebook,
Heart,
Home,
Instagram,
Library,
ListMusic,
Mail,
MapPin,
Navigation,
Pause,
Play,
RefreshCw,
Repeat,
Search,
Share2,
Shuffle,
SkipBack,
SkipForward,
SlidersHorizontal,
Ticket,
Video,
X,
Youtube,
} from "lucide-react";
import { api, sourceDisclosureLines, type ApiResponse } from "./api";
import { ENCORE_BUILD } from "./build-id.generated";
import { isPlaceholderVenue, mapsLinks } from "./encore-maps";
import { marketplaceTicketSearch } from "./encore-marketplace.js";
import { affiliateHref, anyAffiliate, AFFILIATE_CONFIG, PAID_LINK_DISCLOSURE, outHref } from "./encore-affiliate.js";
import { countEvent, sourceBucket } from "./encore-count.js";
import { imageSrcSet } from "./encore-image.js";
import { SOCIAL_LINKS } from "../lib/encore-social.js";
import { venueInfoFor } from "../lib/venue-calendars.js";
import { fmtAsOf } from "./encore-asof.js";
import {
  distanceBadge, radiusClause, radiusCountLine, radiusSentence,
} from "./encore-radius-copy.js";
import {
  artistMatchTier,
  effectiveArtistQuery,
  normalizeSearchText,
  rankArtistMatches,
} from "../lib/artist-search.js";
import {
  emptySearchCopy,
  normalizeSearchBounds,
  searchCountLine,
  searchCoverageNote,
} from "../lib/search-bounds.js";
import {
  anyProviderOn,
  emptyOutcome,
  isProviderSource,
  killedProviders,
  normalizeProviders,
  providerCopy,
  sourceAllowed,
  sourceLabel,
  listenMoreLinks,
  type ProviderFlags,
} from "./provider-copy.js";
import {
  placeholderDisclosure,
  SKELETON_CARDS,
  SKELETON_LINE_CLASSES,
} from "./encore-loading-state.js";
import {
  createSavedMatcher,
  listSaved as listSavedLocal,
  savedStatus,
  subscribeSaved,
  toggleSaved as toggleSavedLocal,
} from "./encore-saved-local.js";
import {
  nextReserveAnnouncement,
  reserveDisclosure,
  type ReserveAnnounceState,
} from "./encore-reserve-disclosure.js";
import { emptyStateCopy, headerCount, viaSourcesFromEvents } from "./header-count.js";
import {
  eventMatchesGenres,
  genreOptions,
  genreResolutionQueue,
  unknownGenreCount,
} from "./encore-genre.js";
import {
  decodeNightParams,
  encodeNightLink,
  matchSharedEvent,
  mixCopy,
  selectMixPool,
  whenRange,
} from "./encore-tonight.js";
import { orderFullFirst, sprinkleMix } from "./encore-track-order.js";
import { embedSnippetFor, eventSharePath, venuePagePath } from "./encore-share-url.js";
import { poolVenueSiteSeed } from "./venue-pool-seed.js";
import {
  hasAnySignup,
  peekPrompt,
  recordSignup,
} from "./encore-updates.js";
import {
  embedAdvanceDelayMs,
  nativeStallVerdict,
  nextIndex,
  shouldSkipSilentEmbed,
  skipAfterFailure,
} from "./encore-player-chain.js";
import {
  claimDisplayedArtists,
  samplerPrefetchAllowed,
  SAMPLER_PREFETCH_LIMIT,
} from "./encore-prefetch.js";

type ConcertEvent = ApiResponse<typeof api, "getEvents">["events"][number];
type VideoItem = ApiResponse<typeof api, "getVlogs">["videos"][number];
type AudioItem = ApiResponse<typeof api, "getArtistAudio">["tracks"][number];
type ArtistInfo = NonNullable<ApiResponse<typeof api, "getArtistAudio">["info"]>;
type Place = NonNullable<ApiResponse<typeof api, "geocode">["place"]>;
type LineupResult = ApiResponse<typeof api, "getLineupAudio">["results"][number];

// One unified track shape for every source. Playback is native: direct
// <audio> for iTunes/Deezer previews, official SoundCloud/Bandcamp embeds
// for full tracks. YouTube embeds are dead in this webview (error 153,
// opaque origin) and are not used for track playback at all.
interface Track {
  key: string;
  providerId: string | null;
  title: string;
  artist: string;
  billingIndex: number;
  album: string | null;
  artwork: string | null;
  durationSec: number | null;
  source: string;
  kind: "preview" | "full";
  audioUrl: string | null;
  altAudioUrl: string | null;
  altSource: string | null;
  embedUrl: string | null;
  streamType: "mp3" | "hls" | null;
  pageUrl: string;
  event?: ConcertEvent;
}

const SOCIAL_ICONS: Record<string, typeof Instagram> = { instagram: Instagram, facebook: Facebook, youtube: Youtube };
function SocialLinks() {
  return (
    <nav aria-label="Encore on social media" className="mt-2 flex flex-wrap items-center gap-2">
      <span className="font-bold text-white">Follow Encore</span>
      {SOCIAL_LINKS.map((l) => { const Icon = SOCIAL_ICONS[l.id]; return (
        <a key={l.id} href={l.href} target="_blank" rel="me noreferrer" aria-label={`Encore on ${l.label} ${l.handle}`}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[#2a2a2a] px-3 py-2 text-[#b3b3b3] hover:border-[#1ed760] hover:text-white focus-visible:outline-2 focus-visible:outline-[#1ed760]">
          {Icon ? <Icon size={16} aria-hidden /> : null}<span>{l.label}</span>
        </a>); })}
    </nav>
  );
}

function toTrack(a: AudioItem, artist: string, billingIndex: number): Track {
  return {
    key: `${artist}:${a.id}`,
    providerId: canonicalProviderId(a.source, a.id),
    title: a.title,
    artist,
    billingIndex,
    album: a.album,
    artwork: a.artwork,
    durationSec: a.durationSec,
    source: a.source,
    kind: a.kind,
    audioUrl: a.audioUrl,
    altAudioUrl: a.altAudioUrl,
    altSource: a.altSource,
    embedUrl: a.embedUrl,
    streamType: a.streamType ?? null,
    pageUrl: a.pageUrl,
  };
}

// A URL is playable only if it parses as https. http is dead by
// construction: on the https site it is mixed content the browser
// blocks, and every real producer (iTunes/Deezer previews, official
// embeds) already emits https. data:/blob:/javascript: never parse
// as https and are dead too.
function validHttpsUrl(u: string | null): string | null {
  if (!u?.trim()) return null;
  try {
    const url = new URL(u.trim());
    if (url.protocol !== "https:" || !url.hostname) return null;
    if (url.username || url.password) return null; // no credentialed URLs
    return url.href;
  } catch {
    return null;
  }
}

// Official embeds only — exact host + player path, matching the two
// producers. A YouTube embed, a soundcloud.com track page, an
// artist.bandcamp.com album page, or any lookalike/subdomain host can
// never mount in the dock iframe. Source/kind must agree with the host
// so dock height and labels (keyed on source) cannot lie.
function validEmbedUrl(t: Track): string | null {
  // Full tracks, plus snipped-preview SoundCloud (kind "preview"):
  // the embed is its fallback when native HLS can't play here.
  if (t.kind !== "full" && !isProviderSource(t.source, "soundcloud"))
    return null;
  const href = validHttpsUrl(t.embedUrl);
  if (!href) return null;
  const url = new URL(href);
  if (url.port) return null; // default https port only
  if (isProviderSource(t.source, "soundcloud"))
    return url.hostname === "w.soundcloud.com" &&
      (url.pathname === "/player/" || url.pathname === "/player")
      ? href
      : null;
  if (isProviderSource(t.source, "bandcamp"))
    return url.hostname === "bandcamp.com" && url.pathname.startsWith("/EmbeddedPlayer/")
      ? href
      : null;
  return null;
}

// Native stream redirect minted by our own sampler route for
// SoundCloud/Bandcamp full tracks (fresh signed URL per play).
// Exact same-origin path shape only — never an arbitrary relative
// or cross-origin URL.
function validStreamRedirect(u: string | null): string | null {
  if (!u) return null;
  const m = u.match(/^\/api\/sampler\?stream=1&url=([^&]+)$/);
  if (!m) return null;
  try {
    const page = new URL(decodeURIComponent(m[1]));
    const bc = /^[a-z0-9-]+\.bandcamp\.com$/i.test(page.hostname);
    const sc = page.hostname === "soundcloud.com";
    return page.protocol === "https:" && (bc || sc) ? u : null;
  } catch {
    return null;
  }
}

let hlsNativeCache: boolean | null = null;
function hlsNative(): boolean {
  if (hlsNativeCache === null) {
    try {
      hlsNativeCache =
        document.createElement("audio").canPlayType(
          "application/vnd.apple.mpegurl",
        ) !== "";
    } catch {
      hlsNativeCache = false;
    }
  }
  return hlsNativeCache;
}

// A track is in embed mode only when it has no native audio —
// native <audio> is the one-tap path on iOS (embed iframes cannot
// autoplay there); the embed survives as fallback for HLS-incapable
// browsers and dead streams.
export const embedMode = (t: Track | null | undefined): boolean =>
  Boolean(t?.embedUrl && !t?.audioUrl);

// Returns a playable track or null (dead). Precedence: native audio
// (full-track stream redirect or preview) > valid embed > alt-only
// promoted to primary. HLS native audio on a browser that cannot
// play HLS (desktop Chrome) yields to the embed instead. The embed
// URL is retained alongside native audio purely as the error
// fallback; embedMode() decides which surface mounts.
export function normalizePlayable(
  t: Track,
  providers?: ProviderFlags | null,
): Track | null {
  // Stage A kill filter: whenever capability is known, a stream whose
  // provider is disabled never plays — primary, embed, or alt (an
  // enabled alt is promoted below when the primary is killed).
  const embedUrl = sourceAllowed(t.source, providers) ? validEmbedUrl(t) : null;
  const audioUrl = sourceAllowed(t.source, providers)
    ? (validHttpsUrl(t.audioUrl) ?? validStreamRedirect(t.audioUrl))
    : null;
  if (audioUrl && !(t.streamType === "hls" && embedUrl && !hlsNative())) {
    const altRaw = sourceAllowed(t.altSource, providers)
      ? validHttpsUrl(t.altAudioUrl)
      : null;
    const alt = altRaw && altRaw !== audioUrl ? altRaw : null;
    return {
      ...t,
      embedUrl,
      audioUrl,
      altAudioUrl: alt,
      altSource: alt ? t.altSource : null,
    };
  }
  if (embedUrl)
    return { ...t, embedUrl, audioUrl: null, altAudioUrl: null, altSource: null };
  const altAudioUrl = sourceAllowed(t.altSource, providers)
    ? validHttpsUrl(t.altAudioUrl)
    : null;
  if (altAudioUrl)
    return {
      ...t,
      embedUrl: null,
      audioUrl: altAudioUrl,
      source: t.altSource ?? t.source,
      altAudioUrl: null,
      altSource: null,
    };
  return null;
}

export const playableTracks = (
  tracks: Track[],
  providers?: ProviderFlags | null,
): Track[] =>
  tracks
    .map((t) => normalizePlayable(t, providers))
    .filter((t): t is Track => t !== null);

// Per-track sourceLabel lives in provider-copy.js (sole provider naming).

function fmtDuration(sec: number | null): string {
  if (!sec) return "";
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

interface NowPlaying {
  event: ConcertEvent;
  tracks: Track[];
  index: number;
  label: string;
  playing: boolean;
}

const DEFAULT_PLACE: Place = {
  city: "Phoenix",
  state: "AZ",
  label: "Phoenix, AZ",
  lat: 33.45,
  lng: -112.07,
};

const QUICK_CITIES = [
  "Phoenix, AZ",
  "Chicago, IL",
  "Austin, TX",
  "Los Angeles, CA",
  "New York, NY",
  "Nashville, TN",
  "Denver, CO",
  "Seattle, WA",
];

const GRADIENTS: Array<[string, string]> = [
  ["#5038a0", "#8d67ab"],
  ["#e13300", "#f59b23"],
  ["#148a08", "#1db954"],
  ["#0d73ec", "#509bf5"],
  ["#bc5900", "#e8115b"],
  ["#777777", "#b3b3b3"],
  ["#7358ff", "#a5678e"],
  ["#006450", "#27856a"],
  ["#8400e7", "#e13300"],
  ["#1e3264", "#2d46b9"],
];

// Nullable locality display (zz-maps-fix-1805 §5.4): venue/city/state
// may be null; omit missing segments, never substitute the searched
// place, never render a placeholder sentinel or dangling separator.
function venueLabel(event: { venue?: string | null }): string {
  return isPlaceholderVenue(event.venue) ? "Venue to be announced" : event.venue!.trim();
}
function placeLocality(event: {
  city?: string | null; state?: string | null;
}): string | null {
  const city = typeof event.city === "string" && !isPlaceholderVenue(event.city)
    ? event.city.trim() : null;
  const state = typeof event.state === "string" && /^[A-Za-z]{2}$/.test(event.state.trim())
    ? event.state.trim().toUpperCase() : null;
  return city ? (state ? `${city}, ${state}` : city) : null;
}
function placeLabel(event: {
  venue?: string | null; city?: string | null; state?: string | null;
}): string {
  const locality = placeLocality(event);
  return locality ? `${venueLabel(event)} · ${locality}` : venueLabel(event);
}

function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function gradientFor(name: string): string {
  const pair = GRADIENTS[hashStr(name) % GRADIENTS.length] ?? GRADIENTS[0];
  return `linear-gradient(135deg, ${pair?.[0]}, ${pair?.[1]})`;
}

// Poster fallback: gradient + disc + name. Never initials, never a
// broken-image glyph.
function PosterFallback({ name, small }: { name: string; small?: boolean }) {
  return (
    <span
      aria-hidden
      style={{ background: gradientFor(name) }}
      className="flex h-full w-full flex-col items-center justify-center gap-1 p-2 text-center text-white/95"
    >
      <Disc3 size={small ? 16 : 34} className="shrink-0 opacity-90" />
      {!small && (
        <span className="line-clamp-3 text-sm leading-tight font-extrabold break-words">
          {name}
        </span>
      )}
    </span>
  );
}

function fmtDate(iso: string): string {
  const [y = 1970, m = 1, d = 1] = iso.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  if (!Number.isFinite(date.getTime()) || date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return "Date TBA";
  const opts: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" };
  if (y !== new Date().getFullYear()) opts.year = "numeric";
  return date.toLocaleDateString("en-US", opts);
}

// fmtDate takes a plain YYYY-MM-DD day. A full ISO timestamp (the
// venue-info search record's `at`) must render as the VIEWER's
// day: slicing the UTC date out of the timestamp presents a
// Phoenix-evening search (2026-12-30T03:02Z = Dec 29 local) as
// "Dec 30". Parse the instant and let toLocaleDateString apply
// the viewer's own timezone.
function fmtTimestampDate(isoTs: string): string {
  const date = new Date(isoTs);
  if (!Number.isFinite(date.getTime())) return "Date TBA";
  const opts: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" };
  if (date.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
  return date.toLocaleDateString("en-US", opts);
}

function fmtTime(t: string | null): string | null {
  if (!t) return null;
  const [h = 0, min = 0] = t.split(":").map(Number);
  const suffix = h >= 12 ? "PM" : "AM";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(min).padStart(2, "0")} ${suffix}`;
}

function isoOf(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// Rolling 30-day grid: event dates are venue-local date strings, so
// bucket by string compare. Multi-day festivals (up to 14 days) show
// on each day; overnight parties stay on their start night. The same
// predicate drives cell counts and the clicked day list, so they match.
function phoenixTodayIso(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Phoenix", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch { return isoOf(new Date()); }
}
function addDaysIso(iso: string, days: number): string {
  const [y=1970,m=1,d=1]=iso.split("-").map(Number);
  const dt=new Date(y,m-1,d+days);
  return isoOf(dt);
}
function eventOnDay(e: ConcertEvent, iso: string): boolean {
  if (e.date===iso) return true;
  if (!e.isFestival || !e.endDate || e.endDate<=e.date) return false;
  if (iso<e.date || iso>e.endDate) return false;
  const span=(Date.parse(e.endDate)-Date.parse(e.date))/86400000;
  return span<=14;
}
function dayEvents(events: ConcertEvent[], iso: string): ConcertEvent[] {
  const seen=new Set<string>(); const out:ConcertEvent[]=[];
  for (const e of events) if (eventOnDay(e,iso) && !seen.has(e.id)) { seen.add(e.id); out.push(e); }
  return out;
}
// Listen more: on-site full tracks stay first and unchanged above
// this; these outbound links resolve to direct artist profiles when
// identity is corroborated server-side, else exact-artist search.
// While resolving the pills are inert (no href) so a tap can never
// land on a search that a direct profile was about to replace; a
// failed resolve falls back to search links, never silence.
function ListenMore({artist, compact=false}:{artist:string; compact?:boolean}) {
  const query=useQuery({
    queryKey:["listen-more",artist.trim().toLowerCase()],
    enabled:artist.trim().length>0,
    staleTime:24*60*60*1000,
    retry:false,
    queryFn:async()=>{
      const res=await fetch(`/api/artist-info?artist=${encodeURIComponent(artist)}&listen=1`);
      if(!res.ok) throw new Error(`listen ${res.status}`);
      const body=await res.json();
      return body?.links??null;
    },
  });
  const loading=query.isPending&&query.fetchStatus!=="idle";
  const links=listenMoreLinks(artist,query.data);
  const pill="inline-flex min-h-9 items-center gap-1 rounded-full border px-3 py-1 text-xs font-bold transition";
  return (
    <div className={compact?"flex flex-wrap items-center gap-x-2 gap-y-1":"mt-6"} aria-label={`Listen more to ${artist} outside Encore`}>
      <span className={compact?"text-xs font-bold text-[#b3b3b3]":"block text-sm font-bold"}>Listen more outside Encore</span>
      <span className="flex flex-wrap gap-2" aria-busy={loading||undefined}>
        {links.map(l=>loading?(
          <span key={l.label} aria-disabled="true"
            className={`${pill} pointer-events-none border-[#3a3a3a] text-[#8a8a8a] opacity-60`}>
            {l.label} <ExternalLink size={12}/>
          </span>
        ):(
          <a key={l.label} href={l.href} target="_blank" rel="noreferrer"
            aria-label={`${l.direct?"Open":"Search"} ${artist} on ${l.label}`}
            className={`${pill} hover:border-white ${l.dim?"border-[#3a3a3a] text-[#8a8a8a]":"border-[#727272] text-white"}`}>
            {l.label} <ExternalLink size={12}/>
          </a>
        ))}
      </span>
    </div>
  );
}

type DatePreset = "all" | "tonight" | "weekend" | "week" | "month" | "custom";

function presetRange(preset: DatePreset): { start: string | null; end: string | null } {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (preset === "all" || preset === "custom") return { start: null, end: null };
  if (preset === "tonight") return { start: isoOf(today), end: isoOf(today) };
  if (preset === "week") {
    const end = new Date(today);
    end.setDate(end.getDate() + 7);
    return { start: isoOf(today), end: isoOf(end) };
  }
  if (preset === "month") {
    const end = new Date(today.getFullYear(), today.getMonth() + 1, 0);
    return { start: isoOf(today), end: isoOf(end) };
  }
  const dow = today.getDay();
  const sat = new Date(today);
  if (dow === 0) sat.setDate(sat.getDate() - 1);
  else if (dow !== 6) sat.setDate(sat.getDate() + (6 - dow));
  const sun = new Date(sat);
  sun.setDate(sun.getDate() + 1);
  return { start: isoOf(dow === 0 || dow === 6 ? today : sat), end: isoOf(sun) };
}

// Snake round-robin Lineup Mix: billing order, then reverse, then billing.
// Quota 3 per artist up to 12 artists, 2 for 13-18. Cross-artist dedupe
// is by recording identity only (canonical provider id or exact stream
// URL, including alt-stream twins) — never by title/album/duration, so
// same-title covers by different artists both stay. Within one artist,
// variant suffixes (remix/acoustic/radio edit/…) collapse to one slot.
// Full SoundCloud/Bandcamp songs lead each artist's pool, iTunes
// previews follow (2026-12-15 full-track priority); quota and
// snake order unchanged, so round one hears full songs.
function canonicalProviderId(source: string, id: string): string | null {
  const prefixed = /^(itunes|deezer):(\d+)$/.exec(id);
  if (prefixed) return `${prefixed[1]}:${prefixed[2]}`;
  if (/^\d+$/.test(id) && isProviderSource(source, "itunes")) return `itunes:${id}`;
  return null; // title-fallback ids, soundcloud/bandcamp, anything else
}

function variantBaseTitle(title: string): string | null {
  let base = title;
  for (let pass = 0; pass < 8; pass++) {
    const stripped = base
      .replace(/\((feat\.?|featuring|with)[^)]*\)/gi, "")
      .replace(/\[(feat\.?|featuring|with)[^\]]*\]/gi, "")
      .replace(/\s+(feat\.?|featuring)\s+.+$/i, "")
      .replace(
        /\s*[\(\[][^()\[\]]*\b(?:remix|radio edit|edit|acoustic|vip|extended|instrumental)\b[^()\[\]]*[\)\]]\s*$/i,
        "",
      )
      .replace(
        /\s+-\s+[^-]*\b(?:remix|radio edit|edit|acoustic|vip|extended|instrumental)\b[^-]*$/i,
        "",
      )
      .trim();
    if (stripped === base) break;
    base = stripped;
  }
  const normalized = normSearch(base);
  return normalized === "" ? null : normalized;
}

// Unknown, not absent: deadline timeout, or zero tracks with a
// failed/unavailable leg. Never label these "no previews".
const isUnknownResult = (r: LineupResult) =>
  r.status === "timeout" ||
  (r.tracks.length === 0 && (r.sourcesUnavailable?.length ?? 0) > 0);

function buildLineupMix(results: LineupResult[]): Track[] {
  const quota = results.length <= 12 ? 3 : 2;
  // Rounds are sprinkled separately (preview-only artists interleaved
  // among full tracks, never a 30s cluster or tail) then concatenated,
  // so every artist debuts in round one before anyone repeats.
  const rounds: Track[][] = [];
  let mix: Track[] = [];
  const pools = results.map((r, i) =>
    orderFullFirst(
      playableTracks(
        r.tracks.map((t) => toTrack(t, r.artist, i)),
        r.providers,
      ),
    ),
  );
  const seenProviderIds = new Set<string>(); // cross-artist identity
  const seenUrls        = new Set<string>(); // cross-artist identity
  const seenWithin      = new Set<string>(); // `${billingIndex}|${base}`

  const isDuplicate = (t: Track): boolean => {
    if (t.providerId && seenProviderIds.has(t.providerId)) return true;
    for (const u of [t.audioUrl, t.altAudioUrl])
      if (u && seenUrls.has(u)) return true;
    const base = variantBaseTitle(t.title);
    return base !== null && seenWithin.has(`${t.billingIndex}|${base}`);
  };

  const takeFrom = (i: number): boolean => {
    const pool = pools[i] ?? [];
    const candidate = pool.find((t) => !isDuplicate(t));
    if (!candidate) return false;
    if (candidate.providerId) seenProviderIds.add(candidate.providerId);
    for (const u of [candidate.audioUrl, candidate.altAudioUrl])
      if (u) seenUrls.add(u);
    const base = variantBaseTitle(candidate.title);
    if (base !== null) seenWithin.add(`${i}|${base}`);
    mix.push(candidate);
    return true;
  };
  for (let round = 0; round < quota; round++) {
    mix = [];
    rounds.push(mix);
    const order =
      round % 2 === 0
        ? results.map((_, i) => i)
        : results.map((_, i) => results.length - 1 - i);
    for (const i of order) {
      const taken = rounds.flat().filter((t) => t.billingIndex === i).length;
      if (taken > round) continue;
      takeFrom(i);
    }
  }
  // Backfill: preview-less / collab-deduped artists leave slots —
  // fill toward the full quota from artists with more previews.
  const target = quota * results.length;
  mix = [];
  rounds.push(mix);
  let progressed = true;
  while (rounds.flat().length < target && progressed) {
    progressed = false;
    for (let i = 0; i < results.length && rounds.flat().length < target; i++) {
      if (takeFrom(i)) progressed = true;
    }
  }
  return rounds.flatMap((r) => sprinkleMix(r));
}

// Lineup order is day-grouped, so first-18 truncation biases to day 1.
// Sample 18 evenly across the whole bill instead.
function sampleMixArtists(artists: string[]): string[] {
  if (artists.length <= 18) return artists;
  const out: string[] = [];
  for (let i = 0; i < 18; i++) {
    const a = artists[Math.round((i * (artists.length - 1)) / 17)];
    if (a && !out.includes(a)) out.push(a);
  }
  return out;
}

function fmtPrice(n: number): string {
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
}

function priceLabel(
  e: ConcertEvent,
  opts: { ignoreSoldOut?: boolean } = {},
): string | null {
  // Unknown seller renders as unknown — never attributed to the listing
  // source (B2). "before fees" rides adjacent to every figure (B3).
  const pricePart =
    e.price === null || e.price === 0
      ? null
      : `${e.priceFrom ? "from " : ""}${fmtPrice(e.price)} · ${
          e.priceSource === "Vivid Seats" ? "resale · " : ""
        }${e.priceSource ?? "seller not listed"} · before fees`;
  if (e.soldOut && !opts.ignoreSoldOut) {
    const soldOutPart = e.soldOutSource
      ? `Sold out on ${e.soldOutSource}`
      : "Sold out";
    // Sold-out never suppresses a known (e.g. resale) price (B4/T4/T7).
    return pricePart ? `${soldOutPart} · ${pricePart}` : soldOutPart;
  }
  return pricePart;
}

// Identical rules to the server norm by construction: one shared
// implementation (lib/artist-search.js), never a copy that can drift.
function normSearch(s: string): string {
  return normalizeSearchText(s);
}

function shuffled<T>(list: T[], seed: number): T[] {
  const out = [...list];
  let s = seed || 1;
  const rand = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = out[i] as T;
    out[i] = out[j] as T;
    out[j] = tmp;
  }
  return out;
}

function withPrice(
  e: ConcertEvent,
  priceMap: Record<string, { price: number; url: string }>,
): ConcertEvent {
  const hit = priceMap[e.id];
  return hit && e.price === null
    ? { ...e, price: hit.price, priceSource: "Vivid Seats", priceUrl: hit.url, priceFrom: true }
    : e;
}

// Live verification patch (detail-open check, 30m server cache):
// verified truth overrides cached listing fields for this session,
// in detail and back on the card. Unknown never patches.
type VerifiedPatch = {
  soldOut: boolean | null;
  soldOutSource: string | null;
  price: number | null;
  priceSource: string | null;
  priceUrl: string | null;
};
function withVerified(
  e: ConcertEvent,
  verifiedMap: Record<string, VerifiedPatch>,
): ConcertEvent {
  const v = verifiedMap[e.id];
  if (!v) return e;
  return {
    ...e,
    ...(v.soldOut !== null
      ? { soldOut: v.soldOut, soldOutSource: v.soldOutSource }
      : {}),
    ...(v.price !== null
      ? { price: v.price, priceSource: v.priceSource, priceUrl: v.priceUrl, priceFrom: true }
      : {}),
  };
}

type AnnouncePoliteness = "polite" | "assertive";

// Single write path for the app-root announcer pair (see the pair at the
// App root). Clear-then-set after a frame + ~60ms so an identical repeat
// is a real DOM change that re-announces; the idempotency key drops
// StrictMode double-effects and re-renders; a per-channel sequence guard
// cancels a pending write when a newer message targets the same channel.
// Region text is never timed-cleared and announcing never moves focus.
// textContent only — track titles in messages are untrusted data.
const announcedKeys = new Set<string>();
const announceSeq: Record<AnnouncePoliteness, number> = {
  polite: 0,
  assertive: 0,
};
const announcePending: Record<
  AnnouncePoliteness,
  { raf: number; timer: ReturnType<typeof setTimeout> | null }
> = {
  polite: { raf: 0, timer: null },
  assertive: { raf: 0, timer: null },
};

function announce(
  text: string,
  politeness: AnnouncePoliteness,
  key: string,
): void {
  if (typeof document === "undefined") return;
  const region = document.getElementById(
    politeness === "assertive" ? "announce-assertive" : "announce-polite",
  );
  // Key is consumed only if the region exists, so a later retry can speak.
  if (!region) return;
  if (announcedKeys.has(key)) return;
  announcedKeys.add(key);

  const pending = announcePending[politeness];
  cancelAnimationFrame(pending.raf);
  if (pending.timer !== null) clearTimeout(pending.timer);
  const seq = ++announceSeq[politeness];

  region.textContent = "";
  pending.raf = requestAnimationFrame(() => {
    if (announceSeq[politeness] !== seq) return;
    pending.timer = setTimeout(() => {
      if (announceSeq[politeness] !== seq) return;
      pending.timer = null;
      region.textContent = text;
    }, 60);
  });
}

// Modal dialog focus contract (filters sheet P0-3, generalized):
// focus moves in on open (initialSelector match first, else first
// focusable), Tab/Shift+Tab trap inside, Escape closes, and focus
// returns to the opener on close. Every aria-modal dialog must use
// this — a modal that never receives focus strands keyboard/SR
// users on the page behind it.
function useModalFocus(
  open: boolean,
  sheetRef: { current: HTMLElement | null },
  onClose: () => void,
  initialSelector?: string,
) {
  useEffect(() => {
    if (!open) return;
    const returnTo =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusables = () =>
      sheetRef.current
        ? [...sheetRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
          )].filter((el) => el.offsetParent !== null || el === document.activeElement)
        : [];
    const t = setTimeout(() => {
      const initial = initialSelector
        ? sheetRef.current?.querySelector<HTMLElement>(initialSelector)
        : null;
      (initial ?? focusables()[0])?.focus();
    }, 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { onClose(); return; }
      if (e.key !== "Tab") return;
      const els = focusables();
      if (els.length === 0) return;
      const first = els[0];
      const last = els[els.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      } else if (!sheetRef.current?.contains(document.activeElement)) {
        // Focus escaped (e.g. opener re-render): pull it back in.
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener("keydown", onKey);
      returnTo?.focus();
    };
    // onClose is a stable setState wrapper at every call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}

export function App() {
  const queryClient = useQueryClient();
  // Shareable night link: /?city=Phoenix&state=AZ&when=tonight&
  // genre=Jazz&play=tonight opens that exact view (encore-tonight.js
  // validates every field). Coords are the public city centroid.
  const [nightLink] = useState(() =>
    typeof window === "undefined"
      ? null
      : decodeNightParams(window.location.search),
  );
  const [place, setPlace] = useState<Place>(() =>
    nightLink?.city && nightLink.coords
      ? {
          city: nightLink.city,
          state: nightLink.state,
          label: nightLink.state
            ? `${nightLink.city}, ${nightLink.state}`
            : nightLink.city,
          lat: nightLink.coords.lat,
          lng: nightLink.coords.lng,
        }
      : DEFAULT_PLACE,
  );
  const [placeNote, setPlaceNote] = useState<string>(() =>
    nightLink?.city
      ? `Showing shows near ${nightLink.city}${nightLink.state ? `, ${nightLink.state}` : ""} from a shared link.`
      : "Showing Phoenix, AZ. Tap the location pill to use your location or search a city.",
  );
  const [playIntent] = useState(() => Boolean(nightLink?.play));
  const [view, setView] = useState<"home" | "saved">("home");
  const [browseMode, setBrowseMode] = useState<"cards"|"calendar"|"grid30">(()=>{try{const v=localStorage.getItem("encore-browse-mode");return v==="calendar"||v==="grid30"?v:"cards"}catch{return "cards"}});
  const [gridOffset, setGridOffset] = useState(0);
  const [gridDay, setGridDay] = useState<string|null>(null);
  const [openEvent, setOpenEvent] = useState<ConcertEvent | null>(null);
  useEffect(() => { countEvent("browses"); }, []);
  useEffect(() => { if (openEvent) countEvent("detail_views"); }, [openEvent?.id]);
  const [datePreset, setDatePreset] = useState<DatePreset>(() =>
    whenRange(nightLink?.when)
      ? "custom"
      : ((nightLink?.when as DatePreset | null) ?? "all"),
  );
  const [customStart, setCustomStart] = useState(
    () => whenRange(nightLink?.when)?.start ?? "",
  );
  const [customEnd, setCustomEnd] = useState(
    () => whenRange(nightLink?.when)?.end ?? "",
  );
  const [maxPrice, setMaxPrice] = useState<number | null>(
    () => nightLink?.maxPrice ?? null,
  );
  const [artistInput, setArtistInput] = useState("");
  const [artistQuery, setArtistQuery] = useState("");
  const [sort, setSort] = useState<"date" | "price">("date");
  const [festivalsOnly, setFestivalsOnly] = useState(() => Boolean(nightLink?.festivalsOnly));
  const [includeNoPrice, setIncludeNoPrice] = useState(false);
  // Genre filter: multi-select canonical genres derived dynamically
  // from resolved artist meta (encore-genre.js); unknown-genre shows
  // hide while active unless includeUnknownGenre (price honesty twin).
  const [selectedGenres, setSelectedGenres] = useState<string[]>(() => nightLink?.genres ?? []);
  const [includeUnknownGenre, setIncludeUnknownGenre] = useState(false);
  const [genreChecking, setGenreChecking] = useState(false);
  const [refreshGen, setRefreshGen] = useState(0);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sourceDetailsOpen, setSourceDetailsOpen] = useState(false);
  const filterSheetRef = useRef<HTMLDivElement>(null);
  // P0-4 (zz-design-verify-2110): filters are a fixed overlay sheet, not
  // an inline panel — opening them must never push first art down
  // (measured 140 -> 584 inline). Focus contract: useModalFocus.
  useModalFocus(filtersOpen, filterSheetRef, () => setFiltersOpen(false));
  // P0-1 fold: no search field on mobile home at rest; the bottom-nav
  // Search tab opens the search view (this flag) with the one input.
  const [searchOpen, setSearchOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const onChange = () => setIsMobile(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  const [locationOpen, setLocationOpen] = useState(false);
  const locationSheetRef = useRef<HTMLDivElement>(null);
  // aria-modal dialog: same focus contract as filters, landing on
  // the city/ZIP input (the primary action), not the close button.
  useModalFocus(locationOpen, locationSheetRef,
    () => setLocationOpen(false), 'input[name="query"]');
  const [locationInput, setLocationInput] = useState("");
  const [locationError, setLocationError] = useState<string | null>(null);
  const [locationCandidates, setLocationCandidates] = useState<Place[]>([]);
  const [nowPlaying, setNowPlaying] = useState<NowPlaying | null>(null);
  // Tonight Mix bookkeeping: label identity + honest skipped/unknown
  // counts while the queue resolves progressively.
  const [mixState, setMixState] = useState<{
    label: string;
    total: number;
    skipped: number;
    unknown: number;
    resolving: boolean;
  } | null>(null);
  const mixGenRef = useRef(0);
  const [repeatQueue, setRepeatQueue] = useState(false);
  const repeatQueueRef = useRef(false);
  useEffect(() => { repeatQueueRef.current = repeatQueue; }, [repeatQueue]);
  // Embed playback confirmation: SoundCloud's Widget protocol
  // (postMessage JSON {method,value} to w.soundcloud.com — the same
  // wire api.js speaks, no external script under script-src 'self')
  // reports ready/play/pause/finish, so a blocked autoplay is
  // detected, not guessed. Bandcamp has no widget API: its state
  // stays unconfirmed and copy stays conditional.
  const embedIframeRef = useRef<HTMLIFrameElement | null>(null);
  const [embedConfirmedKey, setEmbedConfirmedKey] = useState<string | null>(null);
  const [embedNeedsTapKey, setEmbedNeedsTapKey] = useState<string | null>(null);
  const [showTapToPlay, setShowTapToPlay] = useState(false);
  const [progress, setProgress] = useState<{ current: number; duration: number }>({
    current: 0,
    duration: 0,
  });
  const [playerNote, setPlayerNote] = useState<string | null>(null);
  // Announcer routing (parity step): every playerNote speaks politely via
  // the persistent app-root pair, so a note set in the same commit that
  // first mounts the dock still announces, and stop/new-queue clears
  // (setPlayerNote(null)) neither speak nor delete a queued utterance.
  // The episode counter mints a new idempotency key only when the note
  // actually changes (null -> text, or text -> different text), so
  // re-renders and StrictMode double-effects reuse the key and stay
  // silent, while an identical note on a fresh episode speaks again.
  const playerNoteEpisodeRef = useRef(0);
  const prevPlayerNoteRef = useRef<string | null>(null);
  useEffect(() => {
    if (!playerNote) {
      prevPlayerNoteRef.current = null;
      return;
    }
    if (prevPlayerNoteRef.current !== playerNote) {
      playerNoteEpisodeRef.current += 1;
      prevPlayerNoteRef.current = playerNote;
    }
    announce(
      playerNote,
      "polite",
      `player-note:${playerNoteEpisodeRef.current}:${playerNote}`,
    );
  }, [playerNote]);
  const [toast, setToast] = useState<string | null>(null);
  // Email-updates prompt (2026-12-21): EVERY heart press opens it
  // unless already subscribed to that artist/venue on this device
  // (encore-updates gate). No session/dismissal suppression, no
  // waiting on a status check — it opens synchronously in the tap.
  // The obvious "Get email alerts" buttons open it generically
  // (editable artist/venue) so signup never requires a heart.
  const [updatesPrompt, setUpdatesPrompt] = useState<{
    artist: string;
    venue: string | null;
    city: string;
    state: string | null;
    generic?: boolean;
    saved?: boolean;
  } | null>(null);
  // Email prompt is a NON-modal dialog (no aria-modal, no trap, no
  // focus steal on heart tap) — but Escape must still dismiss it.
  useEffect(() => {
    if (!updatesPrompt) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setUpdatesPrompt(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [updatesPrompt]);
  const [updatesArtist, setUpdatesArtist] = useState("");
  const [updatesVenue, setUpdatesVenue] = useState("");
  const [emailAlertsOn, setEmailAlertsOn] = useState(() => hasAnySignup());
  const [updatesScope, setUpdatesScope] = useState<"artist" | "venue" | "both">("both");
  const [updatesEmail, setUpdatesEmail] = useState("");
  const [updatesBusy, setUpdatesBusy] = useState(false);
  const [sharePrompt, setSharePrompt] = useState<string | null>(null);
  const [updatesError, setUpdatesError] = useState<string | null>(null);
  const updatesConfiguredRef = useRef<boolean | null>(null);
  const updatesSendingRef = useRef(false);
  // Prefetch updates status so the heart prompt can show instantly;
  // a failed prefetch leaves it unknown and the heart retries.
  useEffect(() => {
    let live = true;
    fetch("/api/saved?updates=status")
      .then((r) => r.json())
      .then((d) => {
        if (!live) return;
        updatesConfiguredRef.current = Boolean(d?.configured);
        updatesSendingRef.current = Boolean(d?.sendingConfigured);
      })
      .catch(() => { /* stay unknown; heart retries */ });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);
  const [cardLoadingId, setCardLoadingId] = useState<string | null>(null);
  const [dockArtBroken, setDockArtBroken] = useState(false);
  const skipCountRef = useRef(0);
  // Dead-track skipping: tracks skipped for not playing stay in the
  // queue listing, marked. Intent + progress clocks feed the native
  // stall watchdog (a hung stream fires no error event — without a
  // watchdog it buffers in silence forever).
  const [skippedKeys, setSkippedKeys] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const playIntentRef = useRef(false);
  const audibleClockRef = useRef({ key: "", at: 0, currentTime: 0 });
  const loadClockRef = useRef({ key: "", at: 0, bufferedEnd: 0 });
  function resetStallClocks(key: string) {
    const now = Date.now();
    audibleClockRef.current = { key, at: now, currentTime: 0 };
    loadClockRef.current = { key, at: now, bufferedEnd: 0 };
  }
  const playGenRef = useRef(0);
  const cardFetchGenRef = useRef(0);
  const [priceMap, setPriceMap] = useState<Record<string, { price: number; url: string }>>({});
  const [verifiedMap, setVerifiedMap] = useState<Record<string, VerifiedPatch>>({});
  const [pricesLoading, setPricesLoading] = useState(false);
  const priceAttemptedRef = useRef<Set<string>>(new Set());
  const [imageMap, setImageMap] = useState<Record<string, string>>({});
  const imageAttemptedRef = useRef<Set<string>>(new Set());
  const forceKeysRef = useRef<Set<string>>(new Set());
  const artistSearchRef = useRef<HTMLInputElement>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const altTriedRef = useRef<Set<string>>(new Set());
  const [genreMap, setGenreMap] = useState<Record<string, string>>({});
  const [metaArtMap, setMetaArtMap] = useState<Record<string, string>>({});
  const metaAttemptedRef = useRef<Set<string>>(new Set());
  const prefetchAttemptedRef = useRef<Set<string>>(new Set());
  const nowPlayingRef = useRef<NowPlaying | null>(null);
  // Stage A capability as last reported by an audio response (null =
  // unknown: copy names nobody, claims nothing). A flip that disables
  // the currently-playing track's provider stops playback immediately
  // and invalidates audio queries, instead of waiting for navigation.
  const [providersSeen, setProvidersSeen] = useState<ProviderFlags | null>(null);
  const providersSeenRef = useRef<ProviderFlags | null>(null);
  function noteProviders(raw: unknown) {
    const next = normalizeProviders(raw);
    if (!next) return;
    const prev = providersSeenRef.current;
    const changed = !prev || JSON.stringify(prev) !== JSON.stringify(next);
    providersSeenRef.current = next;
    if (changed) setProvidersSeen(next);
    // Kill clearing: provider-derived card metadata must not outlive the
    // provider. Genre/artwork come from the preview providers; imageMap
    // may hold artwork-leg entries mixed with Wikipedia photos, so it
    // clears whole on an iTunes kill and refetches (Wikipedia leg still
    // allowed all-off). Attempted-sets clear too, or a later re-enable
    // could never refetch.
    const killed = killedProviders(prev, next);
    if (killed.includes("itunes") || killed.includes("deezer")) {
      setGenreMap({});
      setMetaArtMap({});
      metaAttemptedRef.current.clear();
    }
    if (killed.includes("itunes")) {
      setImageMap({});
      imageAttemptedRef.current.clear();
    }
    const np = nowPlayingRef.current;
    const current = np?.tracks[np.index];
    if (current && !sourceAllowed(current.source, next)) {
      audioRef.current?.pause();
      audioRef.current?.removeAttribute("src");
      setNowPlaying(null);
      setPlayerNote(null);
    }
    if (prev && changed) {
      // Capability flip: audio queries invalidate below, so the sampler
      // prefetch attempted-set must clear too or a re-enable could never
      // re-warm the displayed window (tap would still fetch on demand).
      prefetchAttemptedRef.current.clear();
      void queryClient.invalidateQueries({ queryKey: ["audio"] });
      void queryClient.invalidateQueries({ queryKey: ["lineup-audio"] });
    }
  }
  // Search-bounds slice 1 (§4): one predicate both sides. The effective
  // (normalized, >=2 chars) query drives the request, query key, local
  // re-filter, filters-active, and empty-state choice; raw input drives
  // only the text field and the too-short hint. Sub-threshold typing
  // therefore never refetches and never empties the browse list.
  const effectiveQuery = effectiveArtistQuery(artistQuery);
  const queryApplied = effectiveQuery !== "";
  const showSearchHint =
    artistInput.trim() !== "" && effectiveArtistQuery(artistInput) === "";
  // Global artist schedule: exact-name Songkick resolution server-side
  // (/api/artist-schedule). schedulePick holds a disambiguation choice
  // (id+slug) for the current query only; a new query resets it.
  const [schedulePick, setSchedulePick] = useState<
    { id: string; slug: string; name: string } | null
  >(null);
  useEffect(() => { setSchedulePick(null); }, [effectiveQuery]);
  const scheduleQuery = useQuery({
    queryKey: ["artist-schedule", effectiveQuery, schedulePick?.id ?? null],
    queryFn: () => api.getArtistSchedule({
      artist: schedulePick?.name ?? effectiveQuery,
      id: schedulePick?.id ?? null,
      slug: schedulePick?.slug ?? null,
    }),
    enabled: queryApplied,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const [visibleCount, setVisibleCount] = useState(36);
  useEffect(() => {
    setVisibleCount(36); setGridOffset(0); setGridDay(null);
  }, [place.label, datePreset, customStart, customEnd, maxPrice, effectiveQuery, festivalsOnly, selectedGenres]);

  useEffect(() => {
    const t = setTimeout(() => setArtistQuery(artistInput.trim()), 300);
    return () => clearTimeout(t);
  }, [artistInput]);

  // No geolocation on load — the prompt only ever fires from the explicit
  // "Use my location" button in the location sheet.

  const range = useMemo(() => {
    if (datePreset === "custom") return { start: customStart || null, end: customEnd || null };
    return presetRange(datePreset);
  }, [datePreset, customStart, customEnd]);

  const eventsKey = ["events", place.city, place.state, place.lat, place.lng, range.start, range.end, effectiveQuery] as const;

  const eventsQuery = useQuery({
    queryKey: eventsKey,
    queryFn: () => {
      const keyStr = JSON.stringify(eventsKey);
      const force = forceKeysRef.current.has(keyStr);
      if (force) forceKeysRef.current.delete(keyStr);
      return api.getEvents({
        city: place.city,
        state: place.state,
        startDate: range.start,
        endDate: range.end,
        artistQuery: effectiveQuery,
        forceRefresh: force,
        // Public place centroid (2dp, minted by geocode/reverse/
        // DEFAULT_PLACE) — never the user's cell, which goes only
        // to reverseGeocode. Shim gate omits anything finer.
        lat: place.lat,
        lng: place.lng,
        coordSource: "centroid",
      });
    },
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
    retry: 1,
    // Stale-while-revalidate, client half: fetchedAt is the OLDEST
    // answering lane (min), so one lane served from the >6h city
    // cache makes the whole city read stale while the server
    // refreshes it in the background. Poll briefly (90s, for at
    // most ~10min after this fetch) to pick up the refreshed lane
    // instead of showing the stale timestamp all session; bounded
    // so a lane that never refreshes cannot poll forever.
    refetchInterval: (query) => {
      const fetchedAt = query.state.data?.fetchedAt;
      if (!fetchedAt) return false;
      const ageMs = Date.now() - Date.parse(fetchedAt);
      if (!Number.isFinite(ageMs) || ageMs <= 6 * 3600_000) return false;
      return Date.now() - query.state.dataUpdatedAt <= 10 * 60_000
        ? 90_000 : false;
    },
  });

  // Saved Shows live only on this device (localStorage) — no server
  // rows, no cross-user visibility, nothing leaves the browser. The
  // shared store (encore-saved-local) owns the canonical encore:saved
  // key, legacy merge, parse-failure quarantine, fresh-read toggle,
  // and cross-tab sync; App must not keep a parallel inline copy
  // (zz-loading-states-1730.md §3).
  const [savedEvents, setSavedEvents] = useState<ConcertEvent[]>(
    () => listSavedLocal().events as ConcertEvent[],
  );
  const [savedQuarantined, setSavedQuarantined] = useState(
    () => savedStatus().quarantined,
  );
  useEffect(
    () =>
      subscribeSaved(() => {
        setSavedEvents(listSavedLocal().events as ConcertEvent[]);
        setSavedQuarantined(savedStatus().quarantined);
      }),
    [],
  );
  const isSavedEvent = useMemo(
    () => createSavedMatcher(savedEvents),
    [savedEvents],
  );
  const openEmailSignup = (prefill?: {
    artist?: string;
    venue?: string | null;
    city?: string;
    state?: string | null;
    generic?: boolean;
    saved?: boolean;
  }) => {
    setToast(null);
    setUpdatesScope(prefill?.venue ? "both" : "artist");
    setUpdatesError(null);
    setUpdatesArtist(prefill?.artist ?? "");
    setUpdatesVenue(prefill?.venue ?? "");
    setUpdatesPrompt({
      artist: prefill?.artist ?? "",
      venue: prefill?.venue ?? null,
      city: prefill?.city || place.city,
      state: prefill?.state ?? place.state,
      generic: prefill?.generic,
      saved: prefill?.saved,
    });
    // Refresh sending status in the background for honest copy;
    // it never gates whether the prompt opens.
    fetch("/api/saved?updates=status")
      .then((r) => r.json())
      .then((d) => {
        updatesConfiguredRef.current = Boolean(d?.configured);
        updatesSendingRef.current = Boolean(d?.sendingConfigured);
      })
      .catch(() => { /* copy stays generic; submit still tries */ });
  };
  // SEO/share-page "Get free email alerts" deep link (?alerts=1):
  // the visitor explicitly tapped it, so open the prefilled signup
  // once. Artist/venue are validated listing names from the link.
  const alertsOpenedRef = useRef(false);
  useEffect(() => {
    if (!nightLink?.alerts || alertsOpenedRef.current) return;
    alertsOpenedRef.current = true;
    openEmailSignup({
      generic: true,
      artist: nightLink.alertArtist ?? undefined,
      venue: nightLink.alertVenue,
      city: nightLink.city || place.city,
      state: nightLink.state || place.state,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const toggleSaved = {
    mutate: (event: ConcertEvent) => {
      let result: ReturnType<typeof toggleSavedLocal> | null = null;
      try {
        result = toggleSavedLocal({ event });
        try { countEvent(result.saved ? "saves" : "unsaves"); } catch { /* meter only */ }
        setSavedEvents(listSavedLocal().events as ConcertEvent[]);
        setSavedQuarantined(savedStatus().quarantined);
      } catch {
        // A storage hiccup must never eat the heart press: the
        // signup prompt below still opens.
        result = null;
      }
      const promptVenue =
        event.venue && !isPlaceholderVenue(event.venue)
          ? event.venue.trim()
          : null;
      // Every heart press prompts — save, unsave, or refused —
      // unless already subscribed to this artist or venue.
      if (peekPrompt(event.artist, promptVenue)) {
        openEmailSignup({
          artist: event.artist,
          venue: promptVenue,
          city: event.city?.trim() || place.city,
          state: event.state?.trim() || place.state,
          saved: result?.saved,
        });
      }
      if (result?.refused) {
        announce(
          typeof result.refused === "string" && result.full
            ? result.refused
            : "That show couldn't be saved.",
          "polite",
          `saved-refused:${event.id}`,
        );
      }
    },
  };

  const rawEvents = useMemo(() => eventsQuery.data?.events ?? [], [eventsQuery.data]);

  // Displayed order (filtered/sorted) — defined before the enrichment
  // effects so photos/meta/sampler-prefetch claim artists the user can
  // actually see, in the order they see them, never rawEvents order
  // (zz-prefetch-expiry-1730.md §2 order mismatch).
  const baseEvents = useMemo(() => {
    let list = rawEvents.map((e) => withVerified(withPrice(e, priceMap), verifiedMap));
    if (queryApplied) {
      // Shared artist-search matcher (lib/artist-search.js): query-side
      // stylization aliases (churches -> CHVRCHES), search-only. Venue
      // is a first-class match field ranked below artist matches; the
      // server already filtered pre-cap, this re-filter applies the
      // identical predicate/ranking and must not re-sort tier order
      // away in default date sort (price sort below may reorder).
      list = rankArtistMatches(list, effectiveQuery);
    }
    if (festivalsOnly) list = list.filter((e) => e.isFestival);
    if (maxPrice !== null) {
      list = list.filter(
        (e) => (e.price !== null && e.price <= maxPrice) || (includeNoPrice && e.price === null),
      );
    }
    if (sort === "price") {
      list = [...list].sort((a, b) => {
        if (a.price === null && b.price === null) return a.date.localeCompare(b.date);
        if (a.price === null) return 1;
        if (b.price === null) return -1;
        return a.price - b.price;
      });
    }
    return list;
  }, [rawEvents, priceMap, verifiedMap, festivalsOnly, maxPrice, sort, effectiveQuery, queryApplied, includeNoPrice]);

  // Genre options/counts derive from the pool after every other
  // filter, before the genre cut, so counts say what selecting a
  // genre would show. A selected genre whose count falls to zero
  // under other filters stays listed so it can be deselected.
  const genreChoices = useMemo(() => {
    const options = genreOptions(baseEvents, genreMap);
    for (const genre of selectedGenres) {
      if (!options.some((o) => o.genre === genre)) options.push({ genre, count: 0 });
    }
    return options;
  }, [baseEvents, genreMap, selectedGenres]);
  const unknownGenreShows = useMemo(
    () => unknownGenreCount(baseEvents, genreMap),
    [baseEvents, genreMap],
  );
  const events = useMemo(
    () =>
      selectedGenres.length === 0
        ? baseEvents
        : baseEvents.filter((e) =>
            eventMatchesGenres(e, genreMap, selectedGenres, includeUnknownGenre)),
    [baseEvents, genreMap, selectedGenres, includeUnknownGenre],
  );

  // Shared playlist link: open the named event as soon as it shows
  // up in the loaded pool (place geocodes first for other cities).
  const sharedEventDoneRef = useRef(false);
  const [sharedAutoPlay, setSharedAutoPlay] = useState(false);
  useEffect(() => {
    const shared = nightLink?.event;
    if (!shared || sharedEventDoneRef.current) return;
    if (eventsQuery.isPlaceholderData || rawEvents.length === 0) return;
    const match = matchSharedEvent(rawEvents, shared);
    if (match) {
      sharedEventDoneRef.current = true;
      setSharedAutoPlay(Boolean(nightLink?.playLineup));
      setOpenEvent(match);
      return;
    }
    // Give up only once the pool is for the link's own city.
    const cityOk =
      !nightLink?.city ||
      place.city.trim().toLowerCase() === nightLink.city.trim().toLowerCase();
    if (cityOk && !eventsQuery.isFetching) {
      sharedEventDoneRef.current = true;
      setToast(`Couldn't find ${shared.name} in the listings anymore — showing what's on instead.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawEvents, place.city, eventsQuery.isFetching, eventsQuery.isPlaceholderData]);

  const mixPool = useMemo(
    () => selectMixPool(events, { todayIso: isoOf(new Date()), datePreset }),
    [events, datePreset],
  );
  const mixHeadline = useMemo(
    () =>
      mixCopy(mixPool, {
        city: place.city,
        genres: selectedGenres,
        maxPrice,
        festivalsOnly,
      }),
    [mixPool, place.city, selectedGenres, maxPrice, festivalsOnly],
  );

  useEffect(() => {
    if (rawEvents.length === 0) return;
    const wantAll = maxPrice !== null || sort === "price";
    const pending = rawEvents.filter(
      (e) => !priceAttemptedRef.current.has(`${place.label}|${e.id}`),
    );
    const batch = wantAll ? pending.slice(0, 72) : pending.slice(0, 24);
    if (batch.length === 0) return;
    let cancelled = false;
    setPricesLoading(true);
    (async () => {
      for (let i = 0; i < batch.length; i += 24) {
        const slice = batch.slice(i, i + 24);
        for (const e of slice) priceAttemptedRef.current.add(`${place.label}|${e.id}`);
        try {
          const res = await api.enrichPrices({
            items: slice.map((e) => ({
              id: e.id,
              artist: e.artist,
              date: e.date,
              city: e.city,
              state: e.state,
              venue: e.venue,
              isFestival: e.isFestival,
            })),
          });
          if (cancelled) return;
          if (res.prices.length > 0) {
            setPriceMap((prev) => {
              const next = { ...prev };
              for (const p of res.prices) next[p.id] = { price: p.price, url: p.url };
              return next;
            });
          }
        } catch {
          // prices are enrichment only; unknown stays unknown
        }
      }
      if (!cancelled) setPricesLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [rawEvents, maxPrice, sort, place.label]);

  // Dynamic, verified artist photos for every visible headliner — checked
  // server-side, nothing hardcoded. Source art is only a fallback.
  useEffect(() => {
    const wanted = claimDisplayedArtists(
      events.slice(0, visibleCount), imageAttemptedRef.current, visibleCount);
    if (wanted.length === 0) return;
    let cancelled = false;
    api
      .getArtistImages({ artists: wanted })
      .then((res) => {
        if (cancelled || res.images.length === 0) return;
        setImageMap((prev) => {
          const next = { ...prev };
          for (const img of res.images) next[img.artist] = img.image;
          return next;
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [events, visibleCount, providersSeen]);

  // Prefetch sampler audio for the first displayed cards so a play tap
  // starts sound synchronously inside the tap gesture (iOS requirement).
  // Mint-free guardrail (zz-prefetch-expiry-1730.md §§4-5.3): this warms
  // durable sampler data only — hosting produces no signed preview URLs,
  // and a future signed provider must resolve at intent/play, never here.
  // Claimed once per artist in displayed order (no re-run fan-out on list
  // changes); Save-Data = intent-only at every rank (tap still fetches and
  // plays); known all-off providers skip the waste entirely.
  useEffect(() => {
    if (!samplerPrefetchAllowed(
      (navigator as { connection?: { saveData?: boolean } }).connection)) return;
    if (providersSeen && !anyProviderOn(providersSeen)) return;
    const queue = claimDisplayedArtists(
      events, prefetchAttemptedRef.current, SAMPLER_PREFETCH_LIMIT);
    if (queue.length === 0) return;
    let cancelled = false;
    (async () => {
      for (let i = 0; i < queue.length && !cancelled; i += 3) {
        await Promise.all(
          queue.slice(i, i + 3).map((artist) =>
            queryClient.prefetchQuery({
              queryKey: ["audio", artist],
              queryFn: async () => {
                const res = await api.getArtistAudio({ artist });
                noteProviders(res.providers);
                return res;
              },
              staleTime: 5 * 60_000,
            }),
          ),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [events, providersSeen, queryClient]);

  // iTunes/Deezer genre + artwork for cards, resolved dynamically.
  useEffect(() => {
    // Known all-off: don't refetch metadata the server gates to empty
    // (unknown still fetches; the server gates). Re-runs on capability
    // change so a kill-clear above can repopulate after a re-enable.
    if (providersSeen && !anyProviderOn(providersSeen)) return;
    // Displayed-order window, claimed once: meta is genre/artwork only
    // (artist-info leg, never the sampler/audio path), so it mints nothing.
    const wanted = claimDisplayedArtists(
      events.slice(0, visibleCount), metaAttemptedRef.current, visibleCount);
    if (wanted.length === 0) return;
    let cancelled = false;
    api
      .getArtistMeta({ artists: wanted })
      .then((res) => {
        if (cancelled) return;
        setGenreMap((prev) => {
          const next = { ...prev };
          for (const m of res.meta) if (m.genre) next[m.artist] = m.genre;
          return next;
        });
        setMetaArtMap((prev) => {
          const next = { ...prev };
          for (const m of res.meta) if (m.artwork) next[m.artist] = m.artwork;
          return next;
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [events, visibleCount, providersSeen]);

  // Genre filter coverage: opening Filters (or an active genre
  // selection) resolves meta for EVERY loaded event's billed artists
  // — headliners first, then lineup — in sequential batches at the
  // shim's own cap, so filtering and counts cover the whole pool,
  // not just the displayed window. Claimed through the same
  // attempted-set as card meta; a cancelled batch unclaims its
  // unresolved artists so a city change can't strand them.
  useEffect(() => {
    if (!filtersOpen && selectedGenres.length === 0) return;
    if (providersSeen && !anyProviderOn(providersSeen)) return;
    const queue = genreResolutionQueue(rawEvents, metaAttemptedRef.current);
    if (queue.length === 0) return;
    let cancelled = false;
    let inFlight: string[] = [];
    setGenreChecking(true);
    (async () => {
      for (let i = 0; i < queue.length; i += 36) {
        if (cancelled) break;
        const batch = queue.slice(i, i + 36).filter((a) => !metaAttemptedRef.current.has(a));
        if (batch.length === 0) continue;
        for (const a of batch) metaAttemptedRef.current.add(a);
        inFlight = batch;
        try {
          const res = await api.getArtistMeta({ artists: batch });
          if (cancelled) break;
          if (res.meta.length > 0) {
            setGenreMap((prev) => {
              const next = { ...prev };
              for (const m of res.meta) if (m.genre) next[m.artist] = m.genre;
              return next;
            });
            setMetaArtMap((prev) => {
              const next = { ...prev };
              for (const m of res.meta) if (m.artwork) next[m.artist] = m.artwork;
              return next;
            });
          }
        } catch {
          // meta is enrichment; unresolved stays unknown-genre
        }
        inFlight = [];
      }
      if (!cancelled) setGenreChecking(false);
    })();
    return () => {
      cancelled = true;
      for (const a of inFlight) metaAttemptedRef.current.delete(a);
      setGenreChecking(false);
    };
  }, [rawEvents, filtersOpen, selectedGenres, providersSeen]);

  const filtersActive =
    datePreset !== "all" || maxPrice !== null || queryApplied || festivalsOnly ||
    selectedGenres.length > 0;

  // Partial-coverage disclosure keys on these normalized name lists,
  // never the aggregate degraded boolean: degraded can be true with
  // sourcesFailed empty (a source responded partially), and gating
  // named copy on the boolean would render a blank source name.
  // Normalization also drops blank/duplicate names from a stale cache.
  const sourceNames = (v: unknown): string[] =>
    Array.isArray(v)
      ? [...new Set(v.filter((n): n is string => typeof n === "string" && n.trim() !== "").map((n) => n.trim()))]
      : [];
  // "listings shown via" derives from the post-client-filter rendered
  // pool (events), never the shim's pre-filter used list: a lane whose
  // every row was price/festival/artist-filtered out shows nothing
  // (0100 defect 1). Shim order is only the ordering hint.
  const shownSources = viaSourcesFromEvents(
    events, sourceNames(eventsQuery.data?.sourcesUsed));
  const failedNames = sourceNames(eventsQuery.data?.sourcesFailed);
  const degradedNames = sourceNames(eventsQuery.data?.sourcesDegraded);
  // SF-01 all-down: every lane failed and none answered. Keys on
  // sourceStates, never failedNames.length alone — partial-zero
  // (1 down, rest answered empty) also has sourcesUsed empty and must
  // stay SF-02c. Absent sourceStates (stale cache shape) => not
  // all-down; honest SF-02c copy beats a guessed SF-01 claim.
  const sourceStates = Array.isArray(eventsQuery.data?.sourceStates)
    ? eventsQuery.data.sourceStates
    : [];
  const allSourcesDown =
    rawEvents.length === 0 &&
    sourceStates.length > 0 &&
    sourceStates.every(
      (s) => s.state === "down" || s.state === "timeout" || s.state === "unknown",
    );
  // Source-coverage disclosure (1622/1645): banner = partial/down/
  // timeout/unknown lines, footnotes = pure not-covered, checked =
  // genuinely searched-empty. Copy is shim-owned; raw reason/notes
  // codes never render here.
  const disclosure = sourceStates.length > 0
    ? sourceDisclosureLines(sourceStates, place.city)
    : {
        // Stale-cache skew: no sourceStates, so the landed name lists
        // stay authoritative; wording stays "couldn't check" because
        // down/timeout/unknown cannot be distinguished from them.
        banner: [
          ...(failedNames.length > 0
            ? [`We couldn't check ${failedNames.join(", ")}, so shows listed only there won't appear.`]
            : []),
          ...(degradedNames.length > 0
            ? [`${degradedNames.join(", ")} returned incomplete listings — some of its shows may be missing.`]
            : []),
        ],
        footnotes: [] as string[],
        checked: [] as string[],
        searched: [] as string[],
        hasBanner: failedNames.length > 0 || degradedNames.length > 0,
      };
  // No all-not-covered heading: StubHub has no scope-limit producer
  // (it searches any city; zero survivors is searched-empty, an empty
  // grid is down/parse), so all six lanes can never be not-covered.
  // Scope limits disclose via disclosure.footnotes below; the generic
  // empty heading stays honest. Re-add only with a StubHub producer.
  const checkedTime =
    eventsQuery.dataUpdatedAt > 0 ? fmtAsOf(eventsQuery.dataUpdatedAt) : null;
  // §6.2 state 3 vs 4: server matches exist (rawEvents, already
  // query-filtered pre-cap) but client price/festival narrowing emptied
  // the grid — the filters are blamed, never the artist query.
  const clientNarrowingActive =
    festivalsOnly || maxPrice !== null || selectedGenres.length > 0;
  const filtersEmptiedMatches =
    queryApplied && rawEvents.length > 0 && clientNarrowingActive;
  // Search bounds slice 2 (§6.2 qualifiers a/c/d + §6.3): copy lives
  // in lib/search-bounds.js; absence (rollback) reads all-unknown and
  // renders tier-1 qualifier e. Qualifier b (sources failed) is owned
  // by the disclosure banner/footnotes appended below, so it is not
  // passed here — naming it twice would double-disclose.
  const searchBounds = normalizeSearchBounds(
    eventsQuery.data?.searchBounds, { artistQuery: effectiveQuery });
  const searchWindowLabel =
    datePreset === "tonight" ? "tonight"
    : datePreset === "weekend" ? "this weekend"
    : datePreset === "week" ? "the next 7 days"
    : datePreset === "month" ? "this month"
    : datePreset === "custom" && (range.start || range.end)
      ? `${range.start ? fmtDate(range.start) : "now"}–${range.end ? fmtDate(range.end) : "later"}`
      : null;
  const emptySearchSubcopy = emptySearchCopy(searchBounds, {
    query: artistQuery,
    city: place.city,
    windowLabel: searchWindowLabel,
    radiusMiles: eventsQuery.data?.radiusApplied &&
        !eventsQuery.data?.radiusPartial
      ? eventsQuery.data?.radiusMiles : null,
    formatDate: fmtDate,
  });
  const rawSearchCount = searchCountLine(searchBounds, {
    query: artistQuery, city: place.city });
  const searchCoverage = searchCoverageNote(searchBounds, {
    formatDate: fmtDate });
  // Reserve-visibility disclosure (zz-reserve-ui-spec.md): a
  // truncated-count frame and, only when provably starved, suburb
  // and/or Dice sentences (Dice per zz-coverage-persource-spec.md §5
  // credited-count gate, never in artist mode). The builder is the
  // only coverage reader for copy; every guard fails silent to
  // today's count line. Festival copy is unlicensed, renders nothing.
  const reserve = reserveDisclosure(eventsQuery.data?.coverage, {
    city: place.city,
    effectiveQuery,
    displayedCount: events.length,
    rawCount: rawEvents.length,
    isPlaceholderData: eventsQuery.isPlaceholderData,
    clientNarrowing: clientNarrowingActive,
  });
  // Radius disclosure (zz-radius-copy-1735): exact three-state line
  // from encore-radius-copy.js — applied split counts, partial, or
  // metro (applied is the normal state since centroid forwarding;
  // metro renders only when no contributing lane applied, and no
  // mileage is claimed then). Reserve's truncated
  // count frame keeps its segment and takes the count-free clause.
  const radiusInput = {
    count: events.length,
    festivalCount: events.filter((e) => e.isFestival).length,
    clubCount: events.filter((e) => !e.isFestival).length,
    label: place.label,
    festivalsOnly,
    radiusApplied: eventsQuery.data?.radiusApplied ?? false,
    radiusPartial: eventsQuery.data?.radiusPartial ?? false,
    radiusMiles: eventsQuery.data?.radiusMiles ?? null,
    festivalRadiusMiles: eventsQuery.data?.festivalRadiusMiles ?? null,
    radiusScope: eventsQuery.data?.radiusScope ?? null,
    widened: eventsQuery.data?.widened ?? false,
  };
  const radiusLine = radiusCountLine(radiusInput);
  const radiusSuffix = (() => {
    const clause = radiusClause(radiusInput);
    return clause ? ` · ${clause}` : "";
  })();
  // The search-bounds truncated line ("Showing the first 120 of N
  // matches") states the same selection cut the reserve frame now
  // states in the count line; rendering both would duplicate it.
  // Placeholder disclosure (zz-loading-states-1730.md §2): previous
  // cards never render under the new city header/count, empty states
  // never assert mid-fetch, fetch cue lives outside the filter panel.
  const loading = placeholderDisclosure({
    isPending: eventsQuery.isPending,
    isFetching: eventsQuery.isFetching,
    isPlaceholderData: eventsQuery.isPlaceholderData,
    visibleCount: events.length,
    city: place.city,
  });
  const searchCount =
    rawSearchCount && !(reserve && searchBounds.searchTruncated)
      ? rawSearchCount
      : null;
  // Header count honesty (1730): copy/predicates in header-count.js.
  // atCap is proven truncation only, never raw === cap alone.
  const coverageData = eventsQuery.data?.coverage;
  // "Didn't respond / couldn't reach" is licensed for down/timeout
  // only; unknown lanes (and stale-cache failed names, whose states
  // cannot be distinguished) are couldn't-check copy.
  const unreachableFailedNames = sourceStates.length > 0
    ? [...new Set(sourceStates
        .filter((s) => s.state === "down" || s.state === "timeout")
        .map((s) => s.label).filter(Boolean))]
    : [];
  const unknownNames = sourceStates.length > 0
    ? [...new Set(sourceStates
        .filter((s) => s.state === "unknown")
        .map((s) => s.label).filter(Boolean))]
    : failedNames;
  const header = headerCount({
    n: events.length, raw: rawEvents.length, city: place.city,
    clientNarrowing: clientNarrowingActive, queryApplied,
    artistQuery, dateScoped: datePreset !== "all",
    reserveSegment: reserve?.countSegment ?? null,
    atCap: Boolean(reserve) || searchBounds.searchTruncated === true ||
      searchBounds.poolTruncated === true ||
      (coverageData != null && coverageData.poolSize > coverageData.returned &&
        coverageData.returned === rawEvents.length),
    sourcesUsed: shownSources, sourcesFailed: unreachableFailedNames,
    sourcesUnknown: unknownNames, sourcesDegraded: degradedNames,
    sourcesNotCovered: sourceStates
      .filter((s) => s.state === "not-covered")
      .map((s) => s.label).filter(Boolean),
    sourcesEmpty: eventsQuery.data?.sourcesEmpty ??
      disclosure.checked,
    sourcesSearched: eventsQuery.data?.sourcesSearched ??
      (sourceStates.length > 0
        ? sourceStates.filter((e) =>
            ["ok", "empty", "partial"].includes(e.state)).map((e) => e.label)
        : null),
  });
  const emptyCopy = emptyStateCopy({
    raw: rawEvents.length, city: place.city, filtersActive,
    clientNarrowing: clientNarrowingActive, queryApplied, artistQuery,
    sourcesFailed: unreachableFailedNames, sourcesUnknown: unknownNames,
    sourcesDegraded: degradedNames,
  });
  // SF-02 exact copy (error-states §5.3, zz-sf02-fix-spec §3/§6):
  // down/timeout lanes only — partial lanes responded and unknown
  // lanes couldn't be checked, so "Couldn't reach" would be false
  // for them; their shim disclosure lines render below unchanged.
  // Placeholder data (previous place) never mints this copy.
  const unreachableNames = eventsQuery.isPlaceholderData
    ? []
    : [...new Set(sourceStates
        .filter((s) => s.state === "down" || s.state === "timeout")
        .map((s) => s.label)
        .filter(Boolean))];
  const joinUnreachable = (names: string[]) =>
    names.length <= 1 ? (names[0] ?? "")
    : names.length === 2 ? `${names[0]} and ${names[1]}`
    : `${names[0]}, ${names[1]}, and ${names.length - 2} more`;
  const partialBanner = unreachableNames.length
    ? `Couldn't reach ${joinUnreachable(unreachableNames)} — this list may be incomplete.`
    : null;
  const partialZeroBody = unreachableNames.length
    ? `Couldn't reach ${joinUnreachable(unreachableNames)} — there may be shows we can't see right now.`
    : null;
  // Provisional count replaces the header segment only in the plain
  // state where that segment is the bare "{n} shows near {city}":
  // filtered/reserve/at-cap segments (header-count licensing) carry
  // honesty the provisional sentence would erase or misstate as a
  // total, so those states keep the header segment + floor clause.
  const provisionalCount =
    unreachableNames.length > 0 && events.length > 0 &&
    !loading.isPlaceholder && !filtersActive &&
    header.segment ===
      `${events.length} show${events.length === 1 ? "" : "s"} near ${place.city}`
      ? `${events.length} event${events.length === 1 ? "" : "s"} in ${place.city} — ${
          unreachableNames.length === 1
            ? "one source"
            : `${unreachableNames.length} sources`
        } didn't respond, so this may be incomplete.`
      : null;
  const countLine = provisionalCount
    ? `${provisionalCount}${radiusSentence(radiusInput)}`
    : header.plain
      ? radiusLine
      : `${header.segment}${radiusSuffix}`;
  // Shim down/timeout lines duplicate the exact banner/body above.
  // Reserve sentences own their missing-shows fact: the partial line
  // restating it as a fetch cause (suburb couldn't-load; Dice
  // incomplete/oversized/pool-truncated) is suppressed so one absence
  // never gets two causes. Distinct partial facts (festival/browse/
  // wrong-state/slug) and unknown lines stay.
  const disclosureLines = disclosure.banner.filter((line) => {
    if (partialBanner &&
        /didn't respond|took too long to respond/.test(line))
      return false;
    if (reserve?.sentenceParts.suburb &&
        /^Some nearby suburb listings on .+ couldn't be loaded\.$/
          .test(line))
      return false;
    if (reserve?.sentenceParts.dice &&
        /^(?:Dice returned (?:incomplete listings|more listings than we could read)|Dice had more listings than we can show at once|Some nearby suburb listings on Dice couldn't be loaded)/
          .test(line))
      return false;
    return true;
  });
  // SF-02/SF-05 status detail (§5.1, zz-sf-assertion-gaps-0112):
  // Checked line + [Details] expansion. Answered = ok/empty/partial
  // (header sourcesSearched precedent); down/timeout/unknown/
  // not-covered never count as checked. Row counts are envelope
  // counts pre-merge (§5.1 contributed counts); a null count claims
  // no number. No sourceStates (stale-cache skew) => no Checked
  // claim at all. Checked line stays visible expanded or not;
  // button text stays exactly "Details" (aria-expanded carries
  // state). Rendered outside any live region by both callers.
  const genuineEmpty = !emptyCopy && !filtersEmptiedMatches &&
    !queryApplied && !filtersActive &&
    !(rawEvents.length > 0 && disclosure.hasBanner);
  const checkedCount = sourceStates.filter((s) =>
    ["ok", "empty", "partial"].includes(s.state)).length;
  const checkedLine = checkedCount === sourceStates.length
    ? `Checked ${sourceStates.length} sources`
    : `Checked ${checkedCount} of ${sourceStates.length} sources`;
  const sourceDetailRow = (s: (typeof sourceStates)[number]) => {
    const shows = s.count !== null && s.count > 0
      ? `${s.count} show${s.count === 1 ? "" : "s"}` : null;
    switch (s.state) {
      case "ok":
        return `${s.label} — ${shows ?? (s.count === 0 ? "no shows listed" : "shows listed")}`;
      case "empty":
        return `${s.label} — no shows listed`;
      case "partial":
        return shows
          ? `${s.label} — ${shows} (incomplete)`
          : `${s.label} — incomplete listings`;
      case "down":
        return `${s.label} — couldn't be reached`;
      case "timeout":
        return `${s.label} — timed out`;
      case "not-covered":
        return `${s.label} — not checked`;
      default:
        return `${s.label} — couldn't be checked`;
    }
  };
  const sourceStatusDetail = (align = "") =>
    sourceStates.length === 0 || loading.isPlaceholder ? null : (
      <div className="mt-2 text-sm text-[#b3b3b3]">
        <div className={`flex flex-wrap items-center gap-2 ${align}`}>
          <p>{checkedTime ? `${checkedLine} · ${checkedTime}` : checkedLine}</p>
          <button
            type="button"
            onClick={() => setSourceDetailsOpen((open) => !open)}
            aria-expanded={sourceDetailsOpen}
            aria-controls={sourceDetailsOpen ? "source-status-detail" : undefined}
            className="rounded-full border border-[#727272] px-4 py-1.5 text-xs font-bold text-white transition hover:border-white"
          >Details</button>
        </div>
        {sourceDetailsOpen && (
          <ul id="source-status-detail" className="mt-2 inline-block text-left">
            {sourceStates.map((s) => (
              <li key={s.slug}>{sourceDetailRow(s)}</li>
            ))}
          </ul>
        )}
      </div>
    );
  // Announcer fingerprint (spec §7): identity + narrowing scope +
  // truncated/reserveNote, never poolSize/remaining/buckets, so pool
  // drift on a background refetch stays silent. Speech goes through
  // the existing polite announcer only; the sentence node itself is
  // plain text with no live region. Placeholder/loading states never
  // record a fingerprint (G3/D4).
  const reserveStateRef = useRef<ReserveAnnounceState | null>(null);
  const reserveAnnounceSeqRef = useRef(0);
  const reserveIdentity =
    `${place.label}|${datePreset}|${range.start ?? ""}|${range.end ?? ""}|${effectiveQuery}`;
  const reserveScope = `${festivalsOnly}|${maxPrice ?? ""}|${includeNoPrice}|${selectedGenres.join(",")}|${includeUnknownGenre}`;
  useEffect(() => {
    if (view !== "home") return;
    if (!eventsQuery.data || eventsQuery.isPlaceholderData ||
        eventsQuery.isFetching) return;
    const decision = nextReserveAnnouncement(reserveStateRef.current, {
      identity: reserveIdentity,
      scope: reserveScope,
      refreshGen,
      disclosure: reserve,
      now: Date.now(),
    });
    reserveStateRef.current = decision.state;
    if (decision.kind && decision.text) {
      announce(
        decision.text,
        "polite",
        `reserve:${++reserveAnnounceSeqRef.current}`,
      );
    }
    // reserve is rebuilt per render; its two strings are the deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    reserve?.countSegment,
    reserve?.sentence,
    reserveIdentity,
    reserveScope,
    refreshGen,
    view,
    eventsQuery.data,
    eventsQuery.isPlaceholderData,
    eventsQuery.isFetching,
  ]);

  function clearFilters() {
    setDatePreset("all");
    setCustomStart("");
    setCustomEnd("");
    setMaxPrice(null);
    setArtistInput("");
    setArtistQuery("");
    setFestivalsOnly(false);
    setSelectedGenres([]);
    setIncludeUnknownGenre(false);
  }

  function refresh() {
    setRefreshGen((g) => g + 1);
    forceKeysRef.current.add(JSON.stringify(eventsKey));
    void queryClient.invalidateQueries({ queryKey: eventsKey });
  }

  function applyPlace(p: Place, note: string) {
    setPlace(p);
    setPlaceNote(note);
    setLocationOpen(false);
    setLocationError(null);
    setLocationCandidates([]);
    setView("home");
    setOpenEvent(null);
  }

  const geocodeMutation = useMutation({
    mutationFn: (query: string) => api.geocode({ query }),
    onSuccess: (res) => {
      if (!res.place && res.candidates.length > 1) {
        setLocationCandidates(res.candidates);
        setLocationError(null);
        return;
      }
      if (res.place) applyPlace(res.place, `Showing shows near ${res.place.label}`);
      else
        setLocationError(
          "Couldn't find that place — Encore covers US cities for now. Try “Austin, TX”.",
        );
    },
    onError: () => setLocationError("Location search failed — try again in a moment."),
  });

  const nightLinkGeocodedRef = useRef(false);
  useEffect(() => {
    if (nightLinkGeocodedRef.current) return;
    nightLinkGeocodedRef.current = true;
    if (nightLink?.city && !nightLink.coords) {
      geocodeMutation.mutate(
        nightLink.state ? `${nightLink.city}, ${nightLink.state}` : nightLink.city,
      );
    }
    // Mount-only: the link is read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function useMyLocation() {
    if (!("geolocation" in navigator)) {
      setLocationError("This browser doesn't offer location access — search a city instead.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        // Round before it leaves the device: city-level is all we need.
        // Zero test after rounding: a 0 axis is the sentinel, not a place.
        const lat = Math.round(pos.coords.latitude * 100) / 100;
        const lng = Math.round(pos.coords.longitude * 100) / 100;
        if (lat === 0 || lng === 0) {
          setLocationError("Couldn't name your location — search a city instead.");
          return;
        }
        api
          .reverseGeocode({ lat, lng })
          .then((res) => {
            if (res.place) applyPlace(res.place, `Using your location: ${res.place.label}`);
            else setLocationError(res.message ?? "Couldn't name your location — search a city instead.");
          })
          .catch(() => setLocationError("Location lookup failed — search a city instead."));
      },
      (err) =>
        setLocationError(
          err.code === err.PERMISSION_DENIED
            ? "Location was denied by this browser — open Encore in Safari and allow location, or search a city instead."
            : err.code === err.TIMEOUT
              ? "Location timed out — try again, or search a city instead."
              : "Location is unavailable in this browser — search a city instead.",
        ),
      { timeout: 10000 },
    );
  }

  // ---- playback: native audio only ----
  // ONE persistent <audio> element for iTunes/Deezer previews; official
  // SoundCloud/Bandcamp embeds for full tracks. Every play tap starts
  // sound synchronously inside the gesture. YouTube is not used for
  // tracks (error 153 in this webview's opaque origin).
  useEffect(() => {
    nowPlayingRef.current = nowPlaying;
  }, [nowPlaying]);

  const SILENT_WAV =
    "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";

  // iOS audioSession hygiene (zz-ios-audio-state-1725 §6): declare a
  // playback session on every play tap — cache-hit included — not only
  // on the async unlock path. Feature-detected; native <audio> defaults
  // to playback, so this is spec hygiene, never a blocker.
  function setPlaybackAudioSession() {
    try {
      const nav = navigator as Navigator & { audioSession?: { type: string } };
      if (nav.audioSession) nav.audioSession.type = "playback";
    } catch {
      // guarded nicety
    }
  }

  // Unlock the audio element inside a tap so a cold fetch can still start
  // sound when it resolves a moment later (iOS gesture rule).
  function unlockAudio() {
    setPlaybackAudioSession();
    const audio = audioRef.current;
    if (!audio || !audio.paused) return;
    // Never resume an old paused track during a fetch; only unlock a
    // fresh element. Hosted CSP media-src allows data: (public/_headers,
    // vercel.json), so the silent WAV is not CSP-blocked; failure would
    // still be non-fatal — the real play() is generation-guarded.
    if (audio.src && !audio.src.startsWith("data:")) return;
    if (!audio.src) audio.src = SILENT_WAV;
    void audio.play().catch(() => undefined);
  }

  function startTrack(track: Track) {
    setDockArtBroken(false);
    setEmbedNeedsTapKey(null);
    if (embedMode(track)) setEmbedConfirmedKey(null);
    playIntentRef.current = true;
    resetStallClocks(track.key);
    const audio = audioRef.current;
    const gen = ++playGenRef.current;
    setProgress({ current: 0, duration: track.kind === "preview" ? 30 : 0 });
    if (track.audioUrl && audio) {
      audio.src = track.audioUrl;
      // No audio.volume assignment, by decision (zz-ios-guards-2210):
      // iOS ignores element volume (hardware buttons own it), there is
      // no volume UI to honor, and the artifact tree already removed
      // its `volume = 1` — hosted matches it. Do not re-add in one tree.
      void audio.play().catch((err: unknown) => {
        if (gen !== playGenRef.current) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        // Autoplay-policy rejection is not a dead track — skipping
        // would fail identically on every next track. Surface the
        // tap. Any other rejection (unsupported/dead stream) is a
        // track that won't play: route through the same fallback /
        // skip path as a media error instead of stalling on
        // tap-to-play. Deferred a tick so nowPlayingRef has
        // committed the track this play() belongs to.
        if (err instanceof DOMException && err.name === "NotAllowedError") {
          setShowTapToPlay(true);
          return;
        }
        setTimeout(() => {
          if (gen !== playGenRef.current) return;
          const np = nowPlayingRef.current;
          if (np?.tracks[np.index]?.key === track.key) handleAudioError();
          else setShowTapToPlay(true);
        }, 0);
      });
    } else if (audio) {
      audio.pause();
      audio.removeAttribute("src");
    }
    setShowTapToPlay(false);
    if ("mediaSession" in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.title,
          artist: track.artist,
          album: track.album ?? undefined,
          artwork: track.artwork ? [{ src: track.artwork, sizes: "600x600" }] : undefined,
        });
      } catch {
        // metadata is a nicety, never a blocker
      }
    }
  }

  function playTracks(event: ConcertEvent, tracks: Track[], index: number, label: string) {
    // Filter dead tracks before any mutation: an all-dead queue toasts
    // in place and leaves current playback (and every generation)
    // untouched — no dock, no navigation.
    const playable = playableTracks(tracks, providersSeenRef.current);
    if (playable.length === 0) {
      setToast(`No playable preview for ${label || "this show"} yet.`);
      return;
    }
    // Remap the tapped position by key: filtering may have removed
    // tracks before it. A tapped dead track (or stale index) starts at
    // the first playable track instead of docking dead.
    const wantedKey = tracks[index]?.key;
    const found = playable.findIndex((t) => t.key === wantedKey);
    const startIndex = found >= 0 ? found : 0;
    const track = playable[startIndex];
    if (!track) return;
    skipCountRef.current = 0;
    setSkippedKeys(new Set());
    setPlayerNote(null);
    startTrack(track);
    // No phantom playing: native audio flips playing on onPlaying;
    // embeds mount immediately.
    setNowPlaying({
      event,
      tracks: playable,
      index: startIndex,
      label,
      playing: embedMode(track),
    });
  }

  function advance(delta: number) {
    const np = nowPlayingRef.current;
    if (!np) return;
    const next = nextIndex({
      index: np.index, length: np.tracks.length, delta,
      repeat: repeatQueueRef.current,
    });
    if (next < 0) {
      setNowPlaying({ ...np, playing: false });
      return;
    }
    const track = np.tracks[next];
    if (!track) return;
    startTrack(track);
    setNowPlaying({
      ...np,
      event: track.event ?? np.event,
      index: next,
      playing: embedMode(track),
    });
  }

  // A track that won't play (error, stall, silent embed) is marked
  // in the queue and auto-skipped with a brief disclosure. The
  // consecutive-failure cap stops a dead queue (offline / provider
  // down, repeat on) from skip-looping forever; it resets whenever
  // a track actually sounds or finishes, so it is a streak cap,
  // never cumulative across a healthy session.
  function failCurrentTrack() {
    const np = nowPlayingRef.current;
    const track = np?.tracks[np.index];
    if (!np || !track) return;
    setSkippedKeys((prev) =>
      prev.has(track.key) ? prev : new Set(prev).add(track.key),
    );
    skipCountRef.current += 1;
    const hasNext =
      np.index + 1 < np.tracks.length ||
      (repeatQueueRef.current && np.tracks.length > 1);
    if (
      skipAfterFailure({
        consecutiveFailures: skipCountRef.current,
        hasNext,
      }) === "stop"
    ) {
      playIntentRef.current = false;
      audioRef.current?.pause();
      setPlayerNote(
        hasNext
          ? "Several tracks wouldn't play — tap play to retry, or pick another track."
          : `Couldn't play “${track.title}” — tap another track.`,
      );
      setNowPlaying({ ...np, playing: false });
      return;
    }
    setPlayerNote(`Couldn't play “${track.title}” — skipped to the next track.`);
    advance(1);
  }

  // Fall-through: a dead stream tries the alternate source for the same
  // song first, then skips to the next track (capped). The user hears
  // music, not an error.
  function handleAudioError() {
    const np = nowPlayingRef.current;
    const track = np?.tracks[np.index];
    const audio = audioRef.current;
    if (!np || !track || !audio || !track.audioUrl) return;
    // Native full-track stream died (expired/blocked): fall back to
    // the official embed for the same track before giving up — on
    // desktop it autoplays; on iOS the honest tap-inside state shows.
    if (track.embedUrl && !altTriedRef.current.has(`embed:${track.key}`)) {
      altTriedRef.current.add(`embed:${track.key}`);
      audio.pause();
      audio.removeAttribute("src");
      setEmbedConfirmedKey(null);
      setPlayerNote(`Stream wouldn't start — switched to the ${track.source} player.`);
      setNowPlaying({
        ...np,
        playing: true,
        tracks: np.tracks.map((t, i) =>
          i === np.index ? { ...t, audioUrl: null } : t,
        ),
      });
      return;
    }
    if (
      track.altAudioUrl &&
      sourceAllowed(track.altSource, providersSeenRef.current) &&
      !altTriedRef.current.has(track.key)
    ) {
      altTriedRef.current.add(track.key);
      resetStallClocks(track.key);
      audio.src = track.altAudioUrl;
      // Generation guard (zz-ios-audio-state-1725 §4): the retry is a
      // new play intent — it invalidates any pending earlier catch, and
      // a superseding tap invalidates this retry's catch, so a stale
      // rejection can never raise tap-to-play over the newer track.
      const gen = ++playGenRef.current;
      void audio.play().catch((err: unknown) => {
        if (gen !== playGenRef.current) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (err instanceof DOMException && err.name === "NotAllowedError") {
          setShowTapToPlay(true);
          return;
        }
        // Alternate stream is dead too: fall through to the skip.
        failCurrentTrack();
      });
      setPlayerNote(`Switched to ${track.altSource ?? "alternate"} stream.`);
      setNowPlaying({
        ...np,
        tracks: np.tracks.map((t, i) =>
          i === np.index
            ? { ...t, source: track.altSource ?? t.source, audioUrl: track.altAudioUrl }
            : t,
        ),
      });
      return;
    }
    failCurrentTrack();
  }

  // Prefetch on intent (optimization batch): pointerdown/hover on a
  // play button starts sampler resolution so the tap that follows
  // plays instantly. Claimed once per artist, capped, Save-Data and
  // known-all-off respected, never autoplays.
  const intentPrefetchRef = useRef<Set<string>>(new Set());
  function prefetchArtistIntent(artist: string) {
    if (!artist || intentPrefetchRef.current.has(artist)) return;
    if (intentPrefetchRef.current.size >= 48) return;
    if (!samplerPrefetchAllowed(
      (navigator as { connection?: { saveData?: boolean } }).connection)) return;
    if (providersSeen && !anyProviderOn(providersSeen)) return;
    if (queryClient.getQueryData(["audio", artist])) return;
    intentPrefetchRef.current.add(artist);
    void queryClient.prefetchQuery({
      queryKey: ["audio", artist],
      queryFn: async () => {
        const res = await api.getArtistAudio({ artist });
        noteProviders(res.providers);
        return res;
      },
      staleTime: 5 * 60_000,
    });
  }

  // Every play button makes sound: card play starts the headliner's top
  // track in place (prefetched, so the tap gesture chain is unbroken)
  // and shows the docked player — it never just navigates.
  function playCard(event: ConcertEvent) {
    // Tap-to-cancel: tapping the fetching card kills its fetch intent;
    // the late resolution is inert (generation guard below). Current
    // playback is never touched by a cancel.
    if (cardLoadingId === event.id) {
      ++cardFetchGenRef.current;
      setCardLoadingId(null);
      return;
    }
    if (event.isFestival && (event.artists?.length ?? 0) >= 2) {
      const label = "Lineup Mix";
      if (nowPlaying?.event.id === event.id && nowPlaying.label === label) {
        togglePlayPause();
        return;
      }
      const fetchGen = ++cardFetchGenRef.current;
      unlockAudio();
      setCardLoadingId(event.id);
      api
        .getLineupAudio({ artists: sampleMixArtists(event.artists ?? []) })
        .then((res) => {
          noteProviders(res.results.find((r) => r.providers)?.providers);
          if (fetchGen !== cardFetchGenRef.current) return;
          const mix = buildLineupMix(res.results);
          if (mix.length > 0) playTracks(event, mix, 0, label);
          else if (res.results.some(isUnknownResult))
            setToast(
              res.results.some((r) => r.status === "timeout")
                ? `Couldn't load ${event.name} previews in time — tap to retry.`
                : `Couldn't load ${event.name} previews just now — tap to retry.`,
            );
          else setToast(`No playable previews for ${event.name} yet.`);
        })
        .catch(() => {
          if (fetchGen !== cardFetchGenRef.current) return;
          setToast(`Couldn't build the ${event.name} mix — tap to retry.`);
        })
        .finally(() => {
          if (fetchGen === cardFetchGenRef.current) setCardLoadingId(null);
        });
      return;
    }
    const label = `${event.artist} sampler`;
    if (nowPlaying?.event.id === event.id && nowPlaying.label === label) {
      togglePlayPause();
      return;
    }
    type AudioData = ApiResponse<typeof api, "getArtistAudio">;
    const cached = queryClient.getQueryData<AudioData>(["audio", event.artist]);
    noteProviders(cached?.providers);
    const cachedTracks = cached
      ? orderFullFirst(
          playableTracks(
            cached.tracks.map((t) => toTrack(t, event.artist, 0)),
            cached.providers ?? providersSeenRef.current,
          ),
        )
      : [];
    if (cachedTracks.length > 0) {
      // A cached card tap supersedes any other card's pending fetch.
      ++cardFetchGenRef.current;
      setCardLoadingId(null);
      // Cache hits never reach unlockAudio(); set the playback session
      // here, synchronously in the tap gesture.
      setPlaybackAudioSession();
      playTracks(event, cachedTracks, 0, label);
      return;
    }
    // All-dead/empty cache falls through to one fetch before toasting.
    const fetchGen = ++cardFetchGenRef.current;
    unlockAudio();
    setCardLoadingId(event.id);
    api
      .getArtistAudio({ artist: event.artist })
      .then((res) => {
        noteProviders(res.providers);
        queryClient.setQueryData(["audio", event.artist], res);
        if (fetchGen !== cardFetchGenRef.current) return;
        const tracks = orderFullFirst(
          playableTracks(
            res.tracks.map((t) => toTrack(t, event.artist, 0)),
            res.providers,
          ),
        );
        if (tracks.length > 0) {
          playTracks(event, tracks, 0, label);
        } else {
          setToast(`No playable previews for ${event.artist} yet.`);
        }
      })
      .catch(() => {
        if (fetchGen !== cardFetchGenRef.current) return;
        setToast(`Couldn't load ${event.artist}'s sampler — tap to retry.`);
      })
      .finally(() => {
        if (fetchGen === cardFetchGenRef.current) setCardLoadingId(null);
      });
  }

  // Tonight Mix: one tap hears the whole city. Queue builds
  // progressively — first resolved batch starts playing, later
  // batches append. Exact-artist sampler resolution is the same
  // getLineupAudio path as Lineup Mix; unresolvable artists are
  // skipped and counted, never replaced with a wrong artist.
  function playTonightMix() {
    const label = mixHeadline.title;
    if (nowPlaying?.label === label && mixState?.label === label) {
      togglePlayPause();
      return;
    }
    const pool = mixPool.events;
    if (pool.length === 0) return;
    const gen = ++mixGenRef.current;
    unlockAudio();
    setMixState({ label, total: pool.length, skipped: 0, unknown: 0, resolving: true });
    let started = false;
    // Fast start: artists already resolved (card prefetch / intent)
    // start playing synchronously; the batch loop below fills the
    // rest and dedupes by track key.
    const cachedFirst: Track[] = [];
    const cachedSecond: Track[] = [];
    const cachedSeen = new Set<string>();
    for (const event of pool) {
      const res = queryClient.getQueryData<{
        tracks: Parameters<typeof toTrack>[0][];
        providers: ProviderFlags | null;
      }>(["audio", event.artist]);
      if (!res?.tracks?.length) continue;
      const tracks = orderFullFirst(
        playableTracks(
          res.tracks.map((t) => ({ ...toTrack(t, event.artist, 0), event })),
          res.providers,
        ),
      );
      const first = tracks.find((t) => !cachedSeen.has(t.key));
      if (!first) continue;
      cachedSeen.add(first.key);
      cachedFirst.push(first);
      const second = tracks.find(
        (t) => t.key !== first.key && !cachedSeen.has(t.key));
      if (second) { cachedSeen.add(second.key); cachedSecond.push(second); }
    }
    let skipped = 0;
    let unknown = 0;
    const secondTracks: Track[] = [...cachedSecond];
    const seenKeys = new Set<string>(cachedSeen);
    if (cachedFirst.length > 0) {
      started = true;
      const queue = sprinkleMix(cachedFirst);
      if (queue[0]?.event) playTracks(queue[0].event, queue, 0, label);
    }
    (async () => {
      for (let i = 0; i < pool.length; i += 4) {
        if (gen !== mixGenRef.current) return;
        const batch = pool.slice(i, i + 4);
        let results: LineupResult[] = [];
        try {
          const res = await api.getLineupAudio({
            artists: batch.map((e) => e.artist),
          });
          noteProviders(res.results.find((r) => r.providers)?.providers);
          results = res.results;
        } catch {
          unknown += batch.length;
        }
        if (gen !== mixGenRef.current) return;
        const fresh: Track[] = [];
        batch.forEach((event, j) => {
          const r = results[j];
          const tracks = r
            ? orderFullFirst(
                playableTracks(
                  r.tracks.map((t) => ({ ...toTrack(t, event.artist, 0), event })),
                  r.providers,
                ),
              )
            : [];
          const first = tracks.find((t) => !seenKeys.has(t.key));
          if (first) {
            seenKeys.add(first.key);
            fresh.push(first);
            const second = tracks.find(
              (t) => t.key !== first.key && !seenKeys.has(t.key),
            );
            if (second) {
              seenKeys.add(second.key);
              secondTracks.push(second);
            }
          } else if (r && isUnknownResult(r)) {
            unknown += 1;
          } else if (r) {
            skipped += 1;
          }
        });
        setMixState({ label, total: pool.length, skipped, unknown, resolving: true });
        if (fresh.length === 0) continue;
        if (!started) {
          started = true;
          // Sprinkle: full tracks lead, preview-only artists are
          // interleaved — never left off, never a 30s cluster.
          const queue = sprinkleMix(fresh);
          const firstTrack = queue[0];
          if (firstTrack?.event) playTracks(firstTrack.event, queue, 0, label);
        } else {
          // Re-sprinkle only the unplayed tail as batches land, so
          // the whole first round stays interleaved, not per-batch.
          setNowPlaying((prev) =>
            prev && prev.label === label
              ? {
                  ...prev,
                  tracks: [
                    ...prev.tracks.slice(0, prev.index + 1),
                    ...sprinkleMix([
                      ...prev.tracks.slice(prev.index + 1),
                      ...fresh,
                    ]),
                  ],
                }
              : prev,
          );
        }
      }
      if (gen !== mixGenRef.current) return;
      if (started && secondTracks.length > 0) {
        setNowPlaying((prev) =>
          prev && prev.label === label
            ? { ...prev, tracks: [...prev.tracks, ...sprinkleMix(secondTracks)] }
            : prev,
        );
      }
      setMixState({ label, total: pool.length, skipped, unknown, resolving: false });
      if (!started) {
        setToast(
          unknown > 0 && skipped === 0
            ? `Couldn't load ${label} previews just now — tap to retry.`
            : `No playable previews for ${label} yet.`,
        );
        setMixState(null);
      }
    })();
  }

  // One share path for night + playlist links: native share
  // sheet, else clipboard, else an honest manual-copy toast.
  // Shared URLs carry only the aggregate share bucket
  // (utm_source=share) so the loop is measurable in Weekly
  // Intent; no identifiers, canonicals stay clean.
  async function shareLink(opts: {
    title: string; text: string; url: string; copiedToast: string;
  }) {
    try {
      const u = new URL(opts.url);
      if (!u.searchParams.has("utm_source")) {
        u.searchParams.set("utm_source", "share");
        u.searchParams.set("utm_medium", "social");
        opts = { ...opts, url: u.toString() };
      }
    } catch { /* unparseable URL shares as-is */ }
    try {
      if (navigator.share) {
        await navigator.share({ title: opts.title, text: opts.text, url: opts.url });
        return;
      }
      throw new Error("no share sheet");
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      try {
        await navigator.clipboard.writeText(opts.url);
        setToast(opts.copiedToast);
      } catch {
        setToast(`Couldn't copy automatically — copy this link: ${opts.url}`);
      }
    }
  }

  // Shareable night link: encodes only the view (city/date/genre/
  // price/festivals + play intent). No identifiers, nothing stored.
  async function shareNight() {
    const when =
      datePreset === "all"
        ? null // recipient recomputes tonight/fallback identically
        : datePreset === "custom"
          ? customStart && customEnd && customStart !== customEnd
            ? `${customStart}..${customEnd}`
            : customStart || customEnd || null
          : datePreset;
    const path = encodeNightLink({
      city: place.city,
      state: place.state,
      when,
      genres: selectedGenres,
      maxPrice,
      festivalsOnly,
      play: true,
    });
    const url = `${window.location.origin}${path}`;
    const topActs = [...new Set(mixPool.events.map((e) => e.artist).filter(Boolean))].slice(0, 3);
    const text = topActs.length
      ? `${mixHeadline.title}: ${topActs.join(", ")}${mixPool.events.length > topActs.length ? " + more" : ""}. Hear the lineups before you pick:`
      : `${mixHeadline.title} — hear who's playing: ${mixHeadline.sub}`;
    await shareLink({ title: mixHeadline.title, text, url,
      copiedToast: "Night link copied — send it to anyone." });
  }

  // Share one show: prefer the artist/venue share page
  // (/artist/<city>/<slug>) — OG card, alerts CTA, internal links,
  // and its Hear-it button cues this bill. Fail-closed: unknown
  // city or generic artist falls back to the night link, which
  // reopens this event with Lineup Mix autoplay intent.
  async function shareEventPlaylist(event: ConcertEvent) {
    const path = eventSharePath(event, place, isPlaceholderVenue) ?? encodeNightLink({
      city: event.city || place.city,
      state: event.state || place.state,
      when: event.date,
      festivalsOnly: Boolean(event.isFestival),
      play: "lineup",
      event: {
        name: event.name,
        artist: event.artist,
        venue:
          event.venue && !isPlaceholderVenue(event.venue) ? event.venue : null,
      },
    });
    const url = `${window.location.origin}${path}`;
    const title = `${event.name} — Lineup Mix`;
    const text = `Hear the ${event.name} lineup before you go${event.venue && !isPlaceholderVenue(event.venue) ? ` — ${event.venue}` : ""}${event.city || place.city ? `, ${event.city || place.city}` : ""}:`;
    await shareLink({ title, text, url,
      copiedToast: "Playlist link copied — send it to anyone." });
  }

  // Embed this player: copy the iframe snippet for this event's
  // share target (lib/embed-player.js renders the framed page).
  // Fail-closed like the share path — no valid share page, no
  // snippet, and the detail view hides the option entirely.
  async function copyEmbedCode(event: ConcertEvent) {
    const snippet = embedSnippetFor(event, place, isPlaceholderVenue);
    if (!snippet) return;
    try {
      await navigator.clipboard.writeText(snippet);
      setToast("Embed code copied — paste it on any site.");
    } catch {
      setToast("Couldn't copy the embed code — try again.");
    }
  }

  function togglePlayPause() {
    // Pause/resume is a newer intent than any pending card fetch.
    ++cardFetchGenRef.current;
    setCardLoadingId(null);
    const nowPlaying = nowPlayingRef.current;
    if (!nowPlaying) return;
    const track = nowPlaying.tracks[nowPlaying.index];
    if (!track) return;
    // Manual resume is the retry affordance after a skip-stop:
    // fresh failure streak, un-mark this track, restart clocks.
    if (!nowPlaying.playing) {
      skipCountRef.current = 0;
      playIntentRef.current = true;
      resetStallClocks(track.key);
      setSkippedKeys((prev) => {
        if (!prev.has(track.key)) return prev;
        const next = new Set(prev);
        next.delete(track.key);
        return next;
      });
    } else {
      playIntentRef.current = false;
    }
    if (embedMode(track)) {
      if (isProviderSource(track.source, "soundcloud")) {
        // Persistent iframe: pause/play in place through the Widget
        // protocol, sent synchronously from this tap gesture.
        scWidget(nowPlaying.playing ? "pause" : "play");
        setEmbedNeedsTapKey(null);
        setNowPlaying({ ...nowPlaying, playing: !nowPlaying.playing });
        return;
      }
      // Bandcamp has no widget API: pause = unmount (stops sound);
      // play remounts with autoplay=true + delegation.
      setNowPlaying({ ...nowPlaying, playing: !nowPlaying.playing });
      return;
    }
    const audio = audioRef.current;
    if (!audio) return;
    if (nowPlaying.playing) {
      audio.pause();
      setNowPlaying({ ...nowPlaying, playing: false });
    } else {
      if (!audio.src && track.audioUrl) audio.src = track.audioUrl;
      const gen = ++playGenRef.current;
      void audio.play().catch((err: unknown) => {
        if (gen !== playGenRef.current) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (err instanceof DOMException && err.name === "NotAllowedError") {
          setShowTapToPlay(true);
          return;
        }
        failCurrentTrack();
      });
      setShowTapToPlay(false);
    }
  }

  function stepTrack(delta: number) {
    // Next/prev is a newer intent than any pending card fetch.
    ++cardFetchGenRef.current;
    setCardLoadingId(null);
    skipCountRef.current = 0;
    advance(delta);
  }

  function stopPlayback() {
    // Stop is a newer intent than any pending card fetch: its late
    // resolution must not resurrect playback after the user stopped.
    ++cardFetchGenRef.current;
    ++mixGenRef.current;
    playIntentRef.current = false;
    setMixState(null);
    setCardLoadingId(null);
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
    }
    setNowPlaying(null);
    setShowTapToPlay(false);
    setPlayerNote(null);
  }

  function scWidget(method: string, value?: string) {
    const frame = embedIframeRef.current;
    if (!frame?.contentWindow) return;
    frame.contentWindow.postMessage(
      JSON.stringify(value === undefined ? { method } : { method, value }),
      "https://w.soundcloud.com",
    );
  }
  function armEmbedWidget() {
    for (const event of ["play", "pause", "finish"])
      scWidget("addEventListener", event);
    const np = nowPlayingRef.current;
    const track = np?.tracks[np.index];
    if (np?.playing && track && isProviderSource(track.source, "soundcloud"))
      scWidget("play");
  }
  // Warm embed origins on the first user gesture anywhere (never on
  // load: no third-party contact before intent), so a later play
  // tap mounts the player fast inside its gesture window.
  useEffect(() => {
    const warm = () => {
      for (const href of ["https://w.soundcloud.com", "https://bandcamp.com"]) {
        const link = document.createElement("link");
        link.rel = "preconnect";
        link.href = href;
        document.head.appendChild(link);
      }
    };
    window.addEventListener("pointerdown", warm, { once: true });
    return () => window.removeEventListener("pointerdown", warm);
  }, []);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== "https://w.soundcloud.com") return;
      let data: { method?: string } | null = null;
      try {
        data = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
      } catch {
        return;
      }
      const np = nowPlayingRef.current;
      const track = np?.tracks[np.index];
      if (!np || !track || !isProviderSource(track.source, "soundcloud")) return;
      if (data?.method === "ready") {
        armEmbedWidget();
      } else if (data?.method === "play") {
        // Confirmed sound resets the dead-track failure streak.
        skipCountRef.current = 0;
        setEmbedConfirmedKey(track.key);
        setEmbedNeedsTapKey(null);
        if (!np.playing) setNowPlaying({ ...np, playing: true });
      } else if (data?.method === "pause") {
        if (np.playing) setNowPlaying({ ...np, playing: false });
      } else if (data?.method === "finish") {
        skipCountRef.current = 0;
        advance(1);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
    // armEmbedWidget/advance read refs + setState only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const currentTrack = nowPlaying?.tracks[nowPlaying.index] ?? null;

  // Blocked-autoplay detection: an embed track that should be
  // playing but never confirmed (SC) / cannot confirm (BC) within
  // 3s surfaces the honest tap-inside-the-player state.
  useEffect(() => {
    if (!nowPlaying?.playing || !embedMode(currentTrack)) return;
    if (embedConfirmedKey === currentTrack.key) return;
    const key = currentTrack.key;
    const isSc = isProviderSource(currentTrack.source, "soundcloud");
    const t = setTimeout(() => {
      const np = nowPlayingRef.current;
      if (!np?.playing || np.tracks[np.index]?.key !== key) return;
      // SoundCloud silence is proven (no play event): iOS blocks
      // embed autoplay and encrypted-HLS-only tracks have no
      // native stream, so this track will never sound on its own.
      // With a next track queued, skip to it (disclosed) instead
      // of stalling the playlist in silence; at queue end, surface
      // the honest tap-inside-the-player state. Bandcamp cannot
      // confirm either way and does autoplay, so it is left alone.
      if (
        shouldSkipSilentEmbed({
          source: currentTrack.source,
          confirmed: embedConfirmedKey === key,
          hasNext: np.index + 1 < np.tracks.length || repeatQueueRef.current,
        })
      ) {
        failCurrentTrack();
        return;
      }
      setEmbedNeedsTapKey(key);
      if (isSc) setNowPlaying({ ...np, playing: false });
    }, 3000);
    return () => clearTimeout(t);
  }, [nowPlaying?.playing, currentTrack?.key, currentTrack?.embedUrl, embedConfirmedKey]);

  // Native stall watchdog: a hung stream (dead signed URL, HLS
  // segment that never lands, preview host that accepts and never
  // sends) fires no error event and used to buffer in silence
  // forever. Poll the progress clocks: skip only when neither
  // audible progress nor load progress has moved for the bound —
  // a slow connection still downloading is never skipped. A
  // paused element (user or OS interruption) is never skipped.
  useEffect(() => {
    if (!nowPlaying || embedMode(currentTrack) || !currentTrack?.audioUrl)
      return;
    const key = currentTrack.key;
    const id = setInterval(() => {
      const np = nowPlayingRef.current;
      const audio = audioRef.current;
      if (!np || !audio || np.tracks[np.index]?.key !== key) return;
      if (audio.paused) return;
      const now = Date.now();
      if (
        nativeStallVerdict({
          intentPlaying: playIntentRef.current,
          ended: audio.ended,
          msSinceAudibleProgress: now - audibleClockRef.current.at,
          msSinceLoadProgress: now - loadClockRef.current.at,
          readyState: audio.readyState,
        })
      )
        failCurrentTrack();
    }, 1000);
    return () => clearInterval(id);
    // failCurrentTrack reads refs + setState only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nowPlaying?.index, currentTrack?.key, currentTrack?.audioUrl]);

  // Playlist chain (2026-12-15): auto-advance across every
  // provider with no tap between songs. Native = ended event,
  // SoundCloud = Widget finish; Bandcamp has no end event, so a
  // duration timer (iTunes-twin duration + load margin) advances
  // it. SoundCloud gets the same timer as a missed-finish net,
  // armed only once playback is confirmed. Pausing (BC unmount /
  // SC pause event) clears the timer via the playing dependency.
  useEffect(() => {
    if (!nowPlaying?.playing || !embedMode(currentTrack)) return;
    const delay = embedAdvanceDelayMs(currentTrack);
    if (delay === null) return;
    if (
      isProviderSource(currentTrack.source, "soundcloud") &&
      embedConfirmedKey !== currentTrack.key
    )
      return;
    const key = currentTrack.key;
    const t = setTimeout(() => {
      const np = nowPlayingRef.current;
      if (np?.playing && np.tracks[np.index]?.key === key) advance(1);
    }, delay);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nowPlaying?.playing, currentTrack?.key, currentTrack?.embedUrl, embedConfirmedKey]);

  // Media Session: lock-screen / notification transport. Native
  // audio surfaces fully; cross-origin embeds may not surface on
  // iOS, but handlers + metadata are registered regardless so the
  // chain is controllable wherever the platform allows.
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    try {
      ms.setActionHandler("play", () => {
        if (!nowPlayingRef.current?.playing) togglePlayPause();
      });
      ms.setActionHandler("pause", () => {
        if (nowPlayingRef.current?.playing) togglePlayPause();
      });
      ms.setActionHandler("nexttrack", () => stepTrack(1));
      ms.setActionHandler("previoustrack", () => stepTrack(-1));
      ms.setActionHandler("stop", () => stopPlayback());
    } catch {
      // handlers are a nicety, never a blocker
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.playbackState = nowPlaying
        ? nowPlaying.playing
          ? "playing"
          : "paused"
        : "none";
    } catch {
      // guarded nicety
    }
  }, [nowPlaying]);

  // Preload the next track while the current plays: native previews
  // buffer in a throwaway element; embeds prefetch their document
  // (autoplay variant is never mounted early — it would sound).
  const preloadRef = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    if (!nowPlaying) return;
    const next = nowPlaying.tracks[nowPlaying.index + 1];
    if (!next) return;
    if (next.audioUrl) {
      if (!preloadRef.current) preloadRef.current = new Audio();
      const el = preloadRef.current;
      if (el.src !== next.audioUrl) {
        el.preload = next.kind === "full" ? "metadata" : "auto";
        el.src = next.audioUrl;
      }
    } else if (embedMode(next) && next.embedUrl) {
      const link = document.createElement("link");
      link.rel = "prefetch";
      link.href = next.embedUrl;
      document.head.appendChild(link);
      return () => link.remove();
    }
  }, [nowPlaying]);

  // Dock-clip fix (zz-dock-clip-fix-1850): no magic bottom offsets. The
  // bottom stack and dock are measured and published as CSS variables on
  // the app root; dock/toast/main offsets derive from them, so the stack
  // can never paint over the attribution row regardless of safe-area,
  // text scaling, or row-height changes. The vars drive only `bottom`
  // offsets and main padding, neither of which changes the measured
  // heights, so no ResizeObserver feedback loop is possible. DOM is not
  // restructured (reparenting would remount the embed iframe).
  const appRootRef = useRef<HTMLDivElement>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  // P0-3 (zz-design-verify-2110): exactly one primary playing surface.
  // The bottom stack (seek + mini transport + attribution) is it for
  // previews; the floating dock survives only to mount the official
  // SoundCloud/Bandcamp embed iframe, stripped of its duplicate title,
  // Stop button, EQ, and attribution. Measured before: dock 274px +
  // stack 157.5px, 2x Stop, title x3, EQ in row+dock (+mini on sm+).
  const dockOpen = Boolean(nowPlaying && embedMode(currentTrack));
  // Synchronous measure before paint on mount and on every state change
  // that can resize the stack/dock, so there is no one-frame clip while
  // waiting for the observer (e.g. preview<->embed, hint/note rows).
  useLayoutEffect(() => {
    const root = appRootRef.current;
    if (!root) return;
    if (stackRef.current)
      root.style.setProperty(
        "--encore-stack-h",
        `${stackRef.current.getBoundingClientRect().height}px`,
      );
    root.style.setProperty(
      "--encore-dock-h",
      dockRef.current
        ? `${dockRef.current.getBoundingClientRect().height}px`
        : "0px",
    );
  }, [
    dockOpen,
    currentTrack?.key,
    currentTrack?.embedUrl,
    nowPlaying?.playing,
    showTapToPlay,
    playerNote,
  ]);
  // Observer covers what state cannot know: resize/rotation across the
  // md breakpoint, safe-area insets, and font scaling/wrapping.
  useEffect(() => {
    const root = appRootRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        const h = e.borderBoxSize?.[0]?.blockSize ?? e.contentRect.height;
        if (e.target === stackRef.current)
          root.style.setProperty("--encore-stack-h", `${h}px`);
        else if (e.target === dockRef.current)
          root.style.setProperty("--encore-dock-h", `${h}px`);
      }
    });
    if (stackRef.current) ro.observe(stackRef.current);
    if (dockRef.current) ro.observe(dockRef.current);
    return () => ro.disconnect();
  }, [dockOpen]);

  // App shell: fixed-height dvh root, main scrolls internally, bottom
  // stack (player + mobile nav) sits in normal flow. A position:fixed
  // bottom bar detaches on iOS Safari while scrolling down (dynamic
  // toolbar collapses, fixed element lags the visual viewport, gap
  // opens below the nav until scroll-up); in-flow it cannot detach.
  return (
    <div ref={appRootRef} className="flex h-dvh overflow-hidden bg-black text-white">
      {/* Announcer pair: the shell's only live regions. Outside the toast,
          dock, nav, and dialog; never inert, never removed, never given
          React children — announce() writes textContent. */}
      <div
        id="announce-polite"
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      />
      <div
        id="announce-assertive"
        className="sr-only"
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
      />
      <aside className="encore-sidebar hidden h-full w-72 shrink-0 flex-col gap-2 p-2 md:flex">
        <div className="rounded-lg bg-[#121212] px-4 pt-4 pb-2">
          <p className="text-2xl font-extrabold tracking-tight">
            Encore<span className="text-[#1db954]">.</span>
          </p>
          <p className="text-xs text-[#b3b3b3]">Music by the people for the people</p>
        </div>
        <nav aria-label="Main" className="rounded-lg bg-[#121212] px-3 py-3">
          <button
            type="button"
            onClick={() => {
              setView("home");
              setOpenEvent(null);
            }}
            className={`flex w-full items-center gap-4 rounded-md px-2 py-2 text-left font-bold transition hover:text-white ${view === "home" && !openEvent ? "text-white" : "text-[#b3b3b3]"}`}
          >
            <Home size={24} /> Home
          </button>
        </nav>
        <div className="flex min-h-0 flex-1 flex-col rounded-lg bg-[#121212] px-3 py-4">
          <button
            type="button"
            onClick={() => {
              setView("saved");
              setOpenEvent(null);
            }}
            className={`flex items-center gap-4 rounded-md px-2 py-1 text-left font-bold transition hover:text-white ${view === "saved" ? "text-white" : "text-[#b3b3b3]"}`}
          >
            <Library size={24} /> Saved Shows
          </button>
          <div className="spotify-scroll mt-3 min-h-0 flex-1 overflow-y-auto">
            {savedEvents.length === 0 ? (
              <div className="px-2 py-2">
                <p className="text-sm text-[#b3b3b3]">
                  {savedQuarantined > 0
                    ? "Some saved shows couldn't be read and were kept aside safely on this browser — they haven't been deleted."
                    : "Nothing saved yet. Tap the heart on a show to keep it here."}
                </p>
                <button
                  type="button"
                  onClick={() => setView("home")}
                  className="mt-2 rounded-full bg-white px-4 py-1.5 text-sm font-bold text-black transition hover:scale-[1.03]"
                >
                  Browse shows
                </button>
              </div>
            ) : (
              savedEvents.map((e) => (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => setOpenEvent(withPrice(e, priceMap))}
                  className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left transition hover:bg-[#1f1f1f]"
                >
                  <Cover event={e} imageMap={imageMap} size={44} />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{e.artist}</span>
                    <span className="block truncate text-xs text-[#b3b3b3]">
                      {fmtDate(e.date)} · {venueLabel(e)}
                    </span>
                  </span>
                </button>
              ))
            )}
          </div>
          <div className="mt-3 border-t border-[#2a2a2a] px-2 pt-3">
            <p className="flex items-center gap-2 text-sm font-bold">
              <MapPin size={16} className="text-[#1db954]" /> {place.label}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-[#b3b3b3]">{placeNote}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => openEmailSignup({ generic: true })}
          className="flex min-h-11 w-full items-center gap-4 rounded-lg bg-[#1db954] px-4 py-2 text-left font-bold text-black transition hover:bg-[#1ed760]"
        >
          <Mail size={24} /> {emailAlertsOn ? "Email alerts on" : "Get email alerts"}
        </button>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
      <main className="min-h-0 flex-1 overflow-y-auto px-2 pt-2 pb-4">
        <div className="spotify-scroll min-h-full rounded-lg bg-[linear-gradient(180deg,#1a2e22_0,#121212_320px)]">
          {openEvent ? (
            <EventDetail
              event={withVerified(withPrice(openEvent, priceMap), verifiedMap)}
              poolEvents={baseEvents}
              imageMap={imageMap}
              saved={isSavedEvent(openEvent)}
              onBack={() => setOpenEvent(null)}
              onVerified={(id, patch) =>
                setVerifiedMap((prev) =>
                  JSON.stringify(prev[id]) === JSON.stringify(patch)
                    ? prev
                    : { ...prev, [id]: patch },
                )
              }
              onToggleSaved={() => toggleSaved.mutate(withPrice(openEvent, priceMap))}
              onPlayTracks={playTracks}
              nowPlaying={nowPlaying}
              onTogglePlayPause={togglePlayPause}
              providers={providersSeen}
              onProvidersSeen={noteProviders}
              anchorLabel={view === "saved" ? undefined : place.label}
              onSharePlaylist={() => void shareEventPlaylist(openEvent)}
              onEmbedPlayer={embedSnippetFor(openEvent, place, isPlaceholderVenue) ? () => void copyEmbedCode(openEvent) : undefined}
              autoPlayPlaylist={sharedAutoPlay}
            />
          ) : view === "saved" ? (
            <section className="px-4 py-6 sm:px-6">
              <h1 className="text-3xl font-extrabold tracking-tight">Saved Shows</h1>
              {savedEvents.length > 0 && (
                <p className="mt-1 text-sm text-[#b3b3b3]">
                  {providerCopy(providersSeen).savedHeader}
                </p>
              )}
              {savedEvents.length === 0 ? (
                <div className="mt-10 rounded-lg bg-[#1f1f1f] p-6 text-center">
                  <ListMusic size={40} className="mx-auto text-[#b3b3b3]" />
                  <p className="mt-3 font-bold">
                    {savedQuarantined > 0
                      ? "Some saved shows couldn't be read."
                      : "Nothing saved yet."}
                  </p>
                  <p className="mt-1 text-sm text-[#b3b3b3]">
                    {savedQuarantined > 0
                      ? "They were kept aside safely on this browser and haven't been deleted. New saves will appear here."
                      : "Tap the heart on any show and it'll wait for you here."}
                  </p>
                  {providerCopy(providersSeen).savedEmpty && (
                    <p className="mt-1 text-sm text-[#b3b3b3]">
                      {providerCopy(providersSeen).savedEmpty}
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => setView("home")}
                    className="mt-4 rounded-full bg-white px-5 py-2 text-sm font-bold text-black transition hover:scale-[1.03]"
                  >
                    Browse shows near {place.city}
                  </button>
                </div>
              ) : (
                <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                  {savedEvents.map((e) => (
                      <EventCard
                      key={e.id}
                      event={withPrice(e, priceMap)}
                      imageMap={imageMap}
                      genre={anyProviderOn(providersSeen) ? genreMap[e.artist] : undefined} artwork={anyProviderOn(providersSeen) ? metaArtMap[e.artist] : undefined} providers={providersSeen}
                      saved
                      loading={cardLoadingId === e.id}
                      playingThis={Boolean(
                        nowPlaying?.event.id === e.id &&
                          nowPlaying.label === `${e.artist} sampler` &&
                          nowPlaying.playing,
                      )}
                      onPlay={() => playCard(withPrice(e, priceMap))}
                      onPrefetch={() => prefetchArtistIntent(e.artist)}
                      onOpen={() => setOpenEvent(withPrice(e, priceMap))}
                      onToggleSaved={() => toggleSaved.mutate(withPrice(e, priceMap))}
                    />
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={() =>
                  openEmailSignup(
                    savedEvents[0]
                      ? {
                          artist: savedEvents[0].artist,
                          venue:
                            savedEvents[0].venue && !isPlaceholderVenue(savedEvents[0].venue)
                              ? savedEvents[0].venue.trim()
                              : null,
                          city: savedEvents[0].city?.trim() || place.city,
                          state: savedEvents[0].state?.trim() || place.state,
                        }
                      : { generic: true },
                  )
                }
                className="mt-8 flex w-full items-center gap-3 rounded-xl bg-[#1db954]/15 px-4 py-3 text-left ring-1 ring-[#1db954]/50 transition hover:bg-[#1db954]/25"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1db954] text-black">
                  <Mail size={20} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-extrabold">Get email alerts</span>
                  <span className="block text-sm text-[#b3b3b3]">
                    Free alerts for any artist or venue: current dates right away, new-date alerts, and a weekly reminder when your favorites have upcoming dates. No spam, unsubscribe anytime.
                  </span>
                </span>
                <span className="shrink-0 rounded-full bg-[#1db954] px-4 py-2 text-sm font-bold text-black">
                  Sign up
                </span>
              </button>
            </section>
          ) : (
            <section className="px-4 pt-2 pb-5 sm:px-6 sm:pt-5">
              <div className="flex items-center gap-2">
                <div className="min-w-0 md:hidden">
                  <p className="text-xl leading-none font-extrabold tracking-tight">
                    Encore<span className="text-[#1db954]">.</span>
                  </p>
                  <p className="mt-1 text-[11px] leading-tight text-[#b3b3b3]">
                    Music by the people for the people
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setLocationOpen(true)}
                  aria-label={`Location: ${place.label}. Change city`}
                  className="ml-auto flex min-h-11 min-w-0 items-center gap-1.5 rounded-full bg-[#1f1f1f] px-3 py-2 text-sm font-bold"
                >
                  <MapPin size={15} className="shrink-0 text-[#1db954]" />
                  <span className="truncate">{place.label}</span>
                  <ChevronDown size={14} className="shrink-0 text-[#b3b3b3]" />
                </button>
              </div>

              <h1 className="sr-only font-extrabold tracking-tight sm:not-sr-only sm:mt-3 sm:text-4xl">
                {loading.headerText}
              </h1>
              <p className="mt-0.5 hidden text-sm text-[#e5e5e5] sm:block">
                {providerCopy(providersSeen).homeHero}
              </p>


              {/* P0-4: ONE chip rail. Every date/price option lives here
                  exactly once (the old inline panel re-rendered Tonight /
                  This weekend / Next 7 days / $50 / $100 a second time).
                  Tap an active chip again to clear it — that replaces the
                  old All dates / Any price chips. The Filters chip opens
                  an overlay sheet holding only what is NOT on this rail
                  (sort, custom dates, include-no-price, refresh, clear). */}
              <div
                className="spotify-scroll -mx-4 mt-2 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:mt-3 sm:px-0"
                role="group"
                aria-label="Quick filters"
              >
                <Chip active={!festivalsOnly} onClick={() => setFestivalsOnly(false)}>
                  All shows
                </Chip>
                <Chip active={festivalsOnly} onClick={() => setFestivalsOnly(true)}>
                  Festivals
                </Chip>
                <Chip active={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
                  <SlidersHorizontal size={14} className="mr-1 inline" /> Filters
                  {(datePreset !== "all" ? 1 : 0) +
                    (maxPrice !== null ? 1 : 0) +
                    (selectedGenres.length > 0 ? 1 : 0) +
                    (sort !== "date" ? 1 : 0) >
                  0
                    ? ` · ${(datePreset !== "all" ? 1 : 0) + (maxPrice !== null ? 1 : 0) + (selectedGenres.length > 0 ? 1 : 0) + (sort !== "date" ? 1 : 0)}`
                    : ""}
                </Chip>
                {(
                  [
                    ["tonight", "Tonight"],
                    ["weekend", "This weekend"],
                    ["week", "Next 7 days"],
                    ["month", "This month"],
                    ["custom", "Pick dates"],
                  ] as Array<[DatePreset, string]>
                ).map(([value, label]) => (
                  <Chip
                    key={value}
                    active={datePreset === value}
                    onClick={() => {
                      if (value === "custom") {
                        // Trip dates: always open the picker; tapping
                        // again edits instead of silently clearing.
                        setDatePreset("custom");
                        setFiltersOpen(true);
                      } else if (datePreset === value) setDatePreset("all");
                      else setDatePreset(value);
                    }}
                  >
                    {value === "custom" ? (
                      <>
                        <CalendarDays size={14} className="mr-1 inline" />
                        {datePreset === "custom" && customStart
                          ? customEnd && customEnd !== customStart
                            ? `${fmtDate(customStart)} – ${fmtDate(customEnd)}`
                            : fmtDate(customStart)
                          : label}
                      </>
                    ) : (
                      label
                    )}
                  </Chip>
                ))}
                {[25, 50, 75, 100, 150, 250].map((price) => (
                  <Chip
                    key={price}
                    active={maxPrice === price}
                    onClick={() => setMaxPrice(maxPrice === price ? null : price)}
                  >
                    {`Up to $${price}`}
                  </Chip>
                ))}
              </div>

              {selectedGenres.length > 0 && (
                <p className="mt-1.5 text-xs text-[#b3b3b3]" aria-live="polite">
                  Genre: {selectedGenres.join(", ")}
                  {genreChecking ? " · still checking genres…" : ""}
                  {!includeUnknownGenre && unknownGenreShows > 0
                    ? ` · ${unknownGenreShows} show${unknownGenreShows === 1 ? "" : "s"} without genre data hidden`
                    : ""}
                </p>
              )}

              {(!isMobile || searchOpen) && (
              <label className="mt-2 flex items-center gap-3 rounded-full bg-[#242424] py-2.5 pr-2 pl-4 ring-1 ring-transparent transition focus-within:bg-[#2a2a2a] focus-within:ring-white/40">
                <Search size={19} className="shrink-0 text-[#b3b3b3]" />
                <span className="sr-only">Search artists or venues</span>
                <input
                  ref={artistSearchRef}
                  name="artistQuery"
                  type="search"
                  autoComplete="off"
                  aria-label="Search artists or venues"
                  value={artistInput}
                  onChange={(e) => setArtistInput(e.target.value)}
                  placeholder="Search artists or venues"
                  className="min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-[#b3b3b3]"
                />
                {artistInput && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setArtistInput("")}
                    className="tap -my-2.5 flex h-11 w-11 shrink-0 items-center justify-center text-[#b3b3b3] hover:text-white"
                  >
                    <X size={18} />
                  </button>
                )}
              </label>
              )}
              {showSearchHint && (!isMobile || searchOpen) && (
                <p className="mt-1.5 text-xs text-[#b3b3b3]" aria-live="polite">
                  Type at least 2 characters to search artists and venues.
                </p>
              )}

              {!queryApplied && !loading.isPlaceholder &&
                mixPool.events.length > 0 && (
                <section
                  aria-label={`${mixHeadline.title} mix`}
                  className={`mt-3 rounded-2xl bg-[linear-gradient(135deg,#1a3a28,#121212)] p-4 ring-1 ${playIntent && !nowPlaying ? "ring-[#1db954]" : "ring-white/10"}`}
                >
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={playTonightMix}
                      onPointerDown={() => mixPool.events.slice(0, 8).forEach((e) => prefetchArtistIntent(e.artist))}
                      onMouseEnter={() => mixPool.events.slice(0, 8).forEach((e) => prefetchArtistIntent(e.artist))}
                      aria-label={
                        nowPlaying?.label === mixHeadline.title
                          ? nowPlaying.playing
                            ? `Pause ${mixHeadline.title} mix`
                            : `Resume ${mixHeadline.title} mix`
                          : `Play ${mixHeadline.title} mix`
                      }
                      className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[#1db954] text-black shadow-lg transition hover:scale-105 hover:bg-[#1ed760]"
                    >
                      {nowPlaying?.label === mixHeadline.title && nowPlaying.playing ? (
                        <Pause size={26} fill="currentColor" />
                      ) : (
                        <Play size={26} fill="currentColor" className="ml-0.5" />
                      )}
                    </button>
                    <div className="min-w-0 flex-1">
                      <h2 className="truncate text-lg leading-tight font-extrabold tracking-tight">
                        {mixHeadline.title}
                      </h2>
                      <p className="truncate text-sm text-[#b3b3b3]">
                        {mixState?.label === mixHeadline.title && mixState.resolving
                          ? "Building your mix…"
                          : `Play ${mixPool.label.toLowerCase()} mix · ${mixHeadline.sub}`}
                      </p>
                      <p className="mt-0.5 text-xs text-[#b3b3b3]">
                        No account. No tracking. Real prices, resale labeled.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void shareNight()}
                      aria-label="Share this night"
                      className="flex shrink-0 items-center gap-1.5 rounded-full border border-[#727272] px-3.5 py-2 text-xs font-bold transition hover:border-white"
                    >
                      <Share2 size={14} /> Share
                    </button>
                  </div>
                  {mixState?.label === mixHeadline.title &&
                    (mixState.skipped > 0 || mixState.unknown > 0) && (
                    <p className="mt-2 text-xs text-[#b3b3b3]" aria-live="polite">
                      {mixState.skipped > 0
                        ? `${mixState.skipped} artist${mixState.skipped === 1 ? "" : "s"} had no playable preview and ${mixState.skipped === 1 ? "was" : "were"} skipped. `
                        : ""}
                      {mixState.unknown > 0
                        ? `Couldn't check ${mixState.unknown} artist${mixState.unknown === 1 ? "" : "s"} just now.`
                        : ""}
                    </p>
                  )}
                  {nowPlaying && mixState?.label === mixHeadline.title &&
                    nowPlaying.label === mixState.label && (
                    <ul className="mt-3 divide-y divide-white/10" aria-label="Mix queue">
                      {nowPlaying.tracks.map((t, i) => (
                        <li key={t.key} className="flex items-center gap-2 py-2">
                          <button
                            type="button"
                            onClick={() =>
                              t.event && playTracks(t.event, nowPlaying.tracks, i, mixState.label)}
                            className="min-w-0 flex-1 text-left"
                            aria-label={`Play ${t.title} by ${t.artist}`}
                          >
                            <span className={`block truncate text-sm font-medium ${i === nowPlaying.index ? "text-[#1db954]" : skippedKeys.has(t.key) ? "text-[#727272]" : ""}`}>
                              {t.artist} — {t.title}
                            </span>
                            <span className="block truncate text-xs text-[#b3b3b3]">
                              {skippedKeys.has(t.key)
                                ? "Skipped — couldn't play · "
                                : ""}
                              {t.event
                                ? `${fmtDate(t.event.date)}${fmtTime(t.event.time) ? ` · ${fmtTime(t.event.time)}` : ""} · ${venueLabel(t.event)}${t.event.price ? ` · ${t.event.priceFrom ? "from " : ""}${fmtPrice(t.event.price)}` : ""}`
                                : ""}
                            </span>
                          </button>
                          {t.event && (
                            <>
                              <button
                                type="button"
                                onClick={() => setOpenEvent(t.event!)}
                                className="shrink-0 rounded-full border border-[#727272] px-3 py-1.5 text-xs font-bold transition hover:border-white"
                              >
                                Show
                              </button>
                              <button
                                type="button"
                                onClick={() => toggleSaved.mutate(t.event!)}
                                aria-label={isSavedEvent(t.event) ? `Unsave ${t.artist} show` : `Save ${t.artist} show`}
                                aria-pressed={isSavedEvent(t.event)}
                                className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-full text-[#b3b3b3] transition hover:text-white"
                              >
                                <Heart
                                  size={18}
                                  fill={isSavedEvent(t.event) ? "#1db954" : "none"}
                                  className={isSavedEvent(t.event) ? "text-[#1db954]" : ""}
                                />
                              </button>
                            </>
                          )}
                        </li>
                      ))}
                      {mixState.resolving && (
                        <li className="py-2 text-xs text-[#b3b3b3]" aria-live="polite">
                          Adding more shows…
                        </li>
                      )}
                    </ul>
                  )}
                </section>
              )}

              {queryApplied && (
                <section aria-label="Artist schedule" className="mt-3 rounded-2xl bg-[#1f1f1f] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-base font-bold">
                      {scheduleQuery.data?.artist?.name ?? artistQuery} — full schedule
                    </h2>
                    {scheduleQuery.data?.status === "ok" &&
                      scheduleQuery.data.events.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const first = scheduleQuery.data!.events[0] as ConcertEvent;
                          playCard({ ...first, isFestival: false, artists: [first.artist] });
                        }}
                        className="flex items-center gap-1.5 rounded-full bg-[#1db954] px-4 py-1.5 text-xs font-bold text-black transition hover:bg-[#1ed760]"
                      >
                        <Play size={13} /> Play sampler
                      </button>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-[#b3b3b3]">
                    Every upcoming city for this artist via Songkick and JamBase. Shows near {place.city} are in the list below.
                  </p>
                  {scheduleQuery.isLoading ? (
                    <p className="mt-3 text-sm text-[#b3b3b3]" aria-live="polite">
                      Finding {artistQuery}&rsquo;s tour dates…
                    </p>
                  ) : scheduleQuery.data?.status === "down" ||
                    scheduleQuery.data?.status === "timeout" ? (
                    <p className="mt-3 text-sm text-[#b3b3b3]">
                      Couldn&rsquo;t load the full schedule just now — that&rsquo;s a lookup failure, not a sign they aren&rsquo;t touring.{" "}
                      <button type="button" onClick={() => void scheduleQuery.refetch()} className="font-bold text-white underline">
                        Try again
                      </button>
                    </p>
                  ) : scheduleQuery.data?.status === "ambiguous" ||
                    scheduleQuery.data?.status === "no_exact_match" ? (
                    <div className="mt-3">
                      <p className="text-sm text-[#b3b3b3]">
                        {scheduleQuery.data.status === "ambiguous"
                          ? `More than one artist is named “${artistQuery}” — pick the right one:`
                          : scheduleQuery.data.candidates.length > 0
                            ? `No exact match for “${artistQuery}”. Did you mean:`
                            : `No artist named “${artistQuery}” found on Songkick.`}
                      </p>
                      {scheduleQuery.data.candidates.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {scheduleQuery.data.candidates.map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => setSchedulePick(c)}
                              className="rounded-full border border-[#727272] px-4 py-1.5 text-xs font-bold transition hover:border-white"
                            >
                              {c.name}
                              {c.upcomingCount != null
                                ? ` · ${c.upcomingCount} upcoming`
                                : ""}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : scheduleQuery.data?.status === "empty" ? (
                    <p className="mt-3 text-sm text-[#b3b3b3]">
                      No upcoming shows listed for {scheduleQuery.data.artist?.name ?? artistQuery} right now.
                      {scheduleQuery.data.degraded ? " One source did not fully respond, so this may be incomplete." : ""}
                    </p>
                  ) : scheduleQuery.data?.status === "ok" ? (<>
                    {scheduleQuery.data.degraded && <p className="mt-2 text-xs text-[#f5c518]">One source did not fully respond, so some dates may be missing.</p>}
                    <ul className="mt-2 divide-y divide-[#2a2a2a]">
                      {(scheduleQuery.data.events as ConcertEvent[]).map((e) => (
                        <li key={e.id} className="flex items-center gap-3 py-2.5">
                          <div className="w-24 shrink-0">
                            <p className="text-sm font-bold">{fmtDate(e.date)}</p>
                            {e.endDate && e.endDate !== e.date && (
                              <p className="text-xs text-[#b3b3b3]">to {fmtDate(e.endDate)}</p>
                            )}
                            {fmtTime(e.time) && e.time !== "03:30" && (
                              <p className="text-xs text-[#b3b3b3]">{fmtTime(e.time)}</p>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => setOpenEvent(e)}
                            className="min-w-0 flex-1 text-left"
                          >
                            <p className="truncate text-sm font-bold">
                              {e.city ?? "City TBA"}
                              {e.state ? `, ${e.state}` : e.country ? `, ${e.country}` : ""}
                              {e.isFestival && (
                                <span className="ml-2 rounded-full bg-[#5038a0] px-2 py-0.5 text-[10px] font-bold tracking-wide uppercase">
                                  Festival
                                </span>
                              )}
                            </p>
                            <p className="truncate text-xs text-[#b3b3b3]">
                              {e.isFestival && e.name !== e.artist ? `${e.name} · ` : ""}
                              {venueLabel(e)}
                            </p>
                          </button>
                          {e.city && e.state && (
                            <button
                              type="button"
                              onClick={() => geocodeMutation.mutate(`${e.city}, ${e.state}`)}
                              className="shrink-0 rounded-full border border-[#727272] px-3 py-1.5 text-xs font-bold transition hover:border-white"
                            >
                              View city
                            </button>
                          )}
                          <a
                            href={outHref(e.url, e.ticketSource ?? e.source, "schedule")}
                            target="_blank"
                            rel={affiliateHref(e.url, e.ticketSource ?? e.source, AFFILIATE_CONFIG).paid ? "sponsored noopener noreferrer" : "noopener noreferrer"}
                            className="flex shrink-0 items-center gap-1 rounded-full bg-white px-3 py-1.5 text-xs font-bold text-black transition hover:scale-[1.03]"
                          >
                            <Ticket size={13} /> Tickets
                          </a>
                        </li>
                      ))}
                    </ul></>
                  ) : null}
                </section>
              )}


              {filtersOpen && (
                <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 sm:items-center sm:p-4">
                  <button
                    type="button"
                    aria-hidden
                    tabIndex={-1}
                    onClick={() => setFiltersOpen(false)}
                    className="absolute inset-0 cursor-default"
                  />
                  <div
                    role="dialog"
                    aria-modal="true"
                    aria-label="Filters"
                    ref={filterSheetRef}
                    className="cs-fade-in relative max-h-[88dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-[#1f1f1f] p-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:rounded-2xl"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <h2 className="text-lg font-bold">Filters</h2>
                      <button
                        type="button"
                        onClick={() => setFiltersOpen(false)}
                        aria-label="Close filters"
                        className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 transition hover:bg-white/20"
                      >
                        <X size={18} />
                      </button>
                    </div>
                    <p className="mt-1 text-sm text-[#b3b3b3]">
                      Date and price chips are in the rail above the shows — tap an
                      active chip again to clear it.
                    </p>
                    <div className="mt-4">
                      <span className="flex items-center gap-1.5 text-sm font-bold">
                        <CalendarDays size={15} className="text-[#b3b3b3]" /> Trip dates
                      </span>
                      <p className="mt-1 text-sm text-[#b3b3b3]">
                        Planning a trip? Pick the exact days you'll be there —
                        we search those dates, even months out. One day is fine.
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                        <label className="flex items-center gap-2 rounded-full bg-[#2a2a2a] px-3 py-1.5">
                          From
                          <input
                            type="date"
                            aria-label="Start date"
                            min={isoOf(new Date())}
                            value={customStart}
                            onChange={(e) => {
                              const v = e.target.value;
                              setCustomStart(v);
                              if (v) {
                                setDatePreset("custom");
                                if (!customEnd || customEnd < v) setCustomEnd(v);
                              }
                            }}
                            className="bg-transparent outline-none [color-scheme:dark]"
                          />
                        </label>
                        <label className="flex items-center gap-2 rounded-full bg-[#2a2a2a] px-3 py-1.5">
                          To
                          <input
                            type="date"
                            aria-label="End date"
                            min={customStart || isoOf(new Date())}
                            value={customEnd}
                            onChange={(e) => {
                              const v = e.target.value;
                              setCustomEnd(v);
                              if (v) {
                                setDatePreset("custom");
                                if (!customStart) setCustomStart(v);
                                else if (v < customStart) setCustomStart(v);
                              }
                            }}
                            className="bg-transparent outline-none [color-scheme:dark]"
                          />
                        </label>
                        {(customStart || customEnd) && (
                          <button
                            type="button"
                            onClick={() => {
                              setCustomStart("");
                              setCustomEnd("");
                              if (datePreset === "custom") setDatePreset("all");
                            }}
                            className="rounded-full border border-[#727272] px-3 py-1.5 font-bold transition hover:border-white"
                          >
                            Clear dates
                          </button>
                        )}
                      </div>
                      {datePreset === "custom" && customStart && (
                        <p className="mt-2 text-sm text-[#b3b3b3]" aria-live="polite">
                          Showing shows{" "}
                          {customEnd && customEnd !== customStart
                            ? `${fmtDate(customStart)} – ${fmtDate(customEnd)}`
                            : `on ${fmtDate(customStart)}`}
                          {" "}in {place.label}.
                        </p>
                      )}
                    </div>
                    {maxPrice !== null && (
                      <div className="mt-4 text-sm leading-relaxed text-[#b3b3b3]">
                        <p>
                          Lowest listed resale prices via Vivid Seats.
                          {includeNoPrice
                            ? " Shows without a listed price are included."
                            : " Shows without a listed price are hidden."}
                          {pricesLoading ? " Still checking prices…" : ""}
                        </p>
                        <label className="tap flex w-full cursor-pointer items-center gap-2 py-1 font-medium text-white">
                          <input
                            type="checkbox"
                            checked={includeNoPrice}
                            onChange={(e) => setIncludeNoPrice(e.target.checked)}
                            className="h-5 w-5 shrink-0 accent-[#1db954]"
                          />
                          Include shows with no price listed
                        </label>
                      </div>
                    )}
                    <div className="mt-4">
                      <span className="flex items-center gap-1.5 text-sm font-bold">
                        <Disc3 size={15} className="text-[#b3b3b3]" /> Genre
                      </span>
                      {genreChoices.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Filter by genre">
                          {genreChoices.map(({ genre, count }) => (
                            <Chip
                              key={genre}
                              active={selectedGenres.includes(genre)}
                              onClick={() =>
                                setSelectedGenres((prev) =>
                                  prev.includes(genre)
                                    ? prev.filter((g) => g !== genre)
                                    : [...prev, genre])}
                            >
                              {genre} · {count}
                            </Chip>
                          ))}
                        </div>
                      ) : (
                        <p className="mt-2 text-sm text-[#b3b3b3]">
                          {genreChecking
                            ? "Checking genres for these shows…"
                            : "No genre data for these shows yet."}
                        </p>
                      )}
                      {genreChoices.length > 0 && genreChecking && (
                        <p className="mt-2 text-sm text-[#b3b3b3]" aria-live="polite">
                          Still checking genres — counts grow as artists resolve.
                        </p>
                      )}
                      {selectedGenres.length > 0 && (
                        <div className="mt-2 text-sm leading-relaxed text-[#b3b3b3]">
                          <p>
                            Matching any billed artist.
                            {includeUnknownGenre
                              ? " Shows without genre data are included."
                              : unknownGenreShows > 0
                                ? ` ${unknownGenreShows} show${unknownGenreShows === 1 ? "" : "s"} without genre data ${unknownGenreShows === 1 ? "is" : "are"} hidden.`
                                : ""}
                          </p>
                          <label className="tap flex w-full cursor-pointer items-center gap-2 py-1 font-medium text-white">
                            <input
                              type="checkbox"
                              checked={includeUnknownGenre}
                              onChange={(e) => setIncludeUnknownGenre(e.target.checked)}
                              className="h-5 w-5 shrink-0 accent-[#1db954]"
                            />
                            Include shows with no genre data
                          </label>
                        </div>
                      )}
                    </div>
                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold">Sort</span>
                      <Chip active={sort === "date"} onClick={() => setSort("date")}>
                        Date
                      </Chip>
                      <Chip active={sort === "price"} onClick={() => setSort("price")}>
                        Price, low to high
                      </Chip>
                    </div>
                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={refresh}
                        disabled={eventsQuery.isFetching}
                        aria-busy={eventsQuery.isFetching}
                        className="flex items-center gap-2 rounded-full bg-[#2a2a2a] px-4 py-2 text-sm font-bold transition hover:bg-[#333] disabled:opacity-50"
                      >
                        <RefreshCw size={15} className={eventsQuery.isFetching ? "animate-spin" : ""} />
                        Refresh listings
                      </button>
                      {filtersActive && (
                        <button
                          type="button"
                          onClick={clearFilters}
                          className="rounded-full px-3 py-2 text-sm font-bold text-[#b3b3b3] underline-offset-4 transition hover:text-white hover:underline"
                        >
                          Clear all filters
                        </button>
                      )}
                    </div>
                    {eventsQuery.data?.refreshSuppressed && (
                      <p role="status" className="mt-2 text-sm text-[#b3b3b3]">
                        Just refreshed — showing the listings already in hand.
                        Try again in about {eventsQuery.data.retryAfterSec ?? 60}s.
                      </p>
                    )}
                    <button
                      type="button"
                      onClick={() => setFiltersOpen(false)}
                      className="mt-5 w-full rounded-full bg-[#1db954] px-5 py-3 text-sm font-bold text-black transition hover:bg-[#1ed760]"
                    >
                      {eventsQuery.isPending || loading.isPlaceholder
                        ? "Updating…"
                        : `Show ${events.length} show${events.length === 1 ? "" : "s"}`}
                    </button>
                  </div>
                </div>
              )}

              <div className="mt-3 sm:mt-4" aria-busy={loading.ariaBusy}>
                {loading.showFetchCue && (
                  <p
                    role="status"
                    className="mb-3 flex items-center gap-2 rounded-lg bg-[#1f1f1f] px-3 py-2 text-sm text-[#e5e5e5]"
                  >
                    <Disc3 size={16} className="shrink-0 animate-spin text-[#1db954]" />
                    {loading.cueText}
                  </p>
                )}
                {eventsQuery.isPending ? (
                  <>
                    <p role="status" className="flex items-center gap-2 text-sm text-[#b3b3b3]">
                      <Disc3 size={18} className="animate-spin text-[#1db954]" />
                      {loading.cueText}
                    </p>
                    <div
                      aria-hidden="true"
                      className="mt-3 grid grid-cols-2 gap-3 sm:mt-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"
                    >
                      {Array.from({ length: SKELETON_CARDS }).map((_, i) => (
                        <div key={i} className="animate-pulse rounded-lg bg-[#181818] p-3">
                          <div className="aspect-square rounded-md bg-[#282828]" />
                          {SKELETON_LINE_CLASSES.map((cls) => (
                            <div key={cls} className={cls} />
                          ))}
                        </div>
                      ))}
                    </div>
                  </>
                ) : eventsQuery.isError ? (
                  <div className="rounded-lg bg-[#1f1f1f] p-6 text-center">
                    {/* Transport error, not SF-01: sources may be fine, so
                        keep this body; only heading/role/actions align. */}
                    <div role="alert">
                      <p className="font-bold">Shows didn't load</p>
                      <p className="mt-1 text-sm text-[#b3b3b3]">
                        Something went wrong on our end. Your filters are saved.
                      </p>
                    </div>
                    <div className="mt-4 flex flex-wrap justify-center gap-2">
                      <button
                        type="button"
                        onClick={refresh}
                        disabled={eventsQuery.isFetching}
                        aria-busy={eventsQuery.isFetching}
                        className="rounded-full bg-[#1db954] px-5 py-2 text-sm font-bold text-black transition hover:bg-[#1ed760] disabled:opacity-50"
                      >
                        Try again
                      </button>
                      <button
                        type="button"
                        onClick={() => setLocationOpen(true)}
                        className="rounded-full border border-[#727272] px-5 py-2 text-sm font-bold transition hover:border-white"
                      >
                        Change city
                      </button>
                    </div>
                  </div>
                ) : loading.suppressEmpty && events.length === 0 ? (
                  <div className="rounded-lg bg-[#1f1f1f] p-6 text-center">
                    <p role="status" className="flex items-center justify-center gap-2 font-bold">
                      <Disc3 size={18} className="animate-spin text-[#1db954]" />
                      {loading.cueText ?? "Updating…"}
                    </p>
                    <p className="mt-1 text-sm text-[#b3b3b3]">
                      Hang tight — results for {place.city} are on their way.
                    </p>
                  </div>
                ) : allSourcesDown && !loading.isPlaceholder ? (
                  <div className="rounded-lg bg-[#1f1f1f] p-6 text-center">
                    {/* SF-01: alert carries heading+body only; detail rows
                        and buttons sit outside it so the assertive
                        announcement names the failure + retry without
                        reading all source rows. key re-inserts the alert
                        when a retry fails again (same text would not
                        re-announce). Focus is never moved. */}
                    <div key={eventsQuery.dataUpdatedAt} role="alert">
                      <h2 className="text-base font-bold">Shows didn't load</h2>
                      <p className="mt-1 text-sm text-[#b3b3b3]">
                        We couldn't reach any listing sources just now, so we
                        don't know what's on near {place.city} yet. This
                        doesn't mean nothing is playing.
                      </p>
                      <span className="sr-only">
                        Use Try again to retry, or Change city to search
                        somewhere else.
                      </span>
                    </div>
                    <p className="mt-4 text-xs font-bold tracking-wide text-[#b3b3b3] uppercase">
                      Checked 0 of {sourceStates.length} sources
                      {checkedTime ? ` · ${checkedTime}` : ""}
                    </p>
                    <ul className="mt-2 inline-block text-left text-sm text-[#b3b3b3]">
                      {sourceStates.map((s) => (
                        <li key={s.slug}>
                          {s.label} —{" "}
                          {s.state === "timeout"
                            ? "timed out"
                            : s.state === "down"
                              ? "couldn't be reached"
                              : "couldn't be checked"}
                        </li>
                      ))}
                    </ul>
                    <div className="mt-4 flex flex-wrap justify-center gap-2">
                      <button
                        type="button"
                        onClick={refresh}
                        disabled={eventsQuery.isFetching}
                        aria-busy={eventsQuery.isFetching}
                        className="rounded-full bg-[#1db954] px-5 py-2 text-sm font-bold text-black transition hover:bg-[#1ed760] disabled:opacity-50"
                      >
                        {eventsQuery.isFetching ? "Trying again…" : "Try again"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setLocationOpen(true)}
                        className="rounded-full border border-[#727272] px-5 py-2 text-sm font-bold transition hover:border-white"
                      >
                        Change city
                      </button>
                    </div>
                  </div>
                ) : rawEvents.length === 0 && !emptyCopy &&
                  (disclosure.hasBanner || disclosure.footnotes.length > 0) ? (
                  <div className="rounded-lg bg-[#1f1f1f] p-6 text-center">
                    <img
                      src="/mascot-shrug.png"
                      width={128}
                      height={128}
                      loading="lazy"
                      decoding="async"
                      alt="Encore mascot, a chibi girl in green headphones, shrugging"
                      className="mx-auto mb-3 h-32 w-32 rounded-2xl"
                    />
                    {/* SF-02c (§5.3): exact heading/body in a polite
                        status region (key re-inserts on failed retry);
                        buttons stay outside it. Non-unreachable mixes
                        (unknown/partial only) share the headline; their
                        shim disclosure lines below carry the specifics,
                        never a "No shows found" claim (ruling 0103). */}
                    <div
                      key={partialZeroBody ? eventsQuery.dataUpdatedAt : undefined}
                      role={partialZeroBody ? "status" : undefined}
                      aria-atomic={partialZeroBody ? true : undefined}
                    >
                      <p className="font-bold">
                        {partialZeroBody
                          ? `No shows to show yet near ${place.city}`
                          : disclosure.hasBanner
                            ? `No shows to show yet near ${place.city}`
                            : disclosure.searched.length > 0
                              ? `No shows found near ${place.city} for these dates.`
                              : `No source covers ${place.city} yet.`}
                      </p>
                      <div className="mt-1 text-sm text-[#b3b3b3]">
                        {partialZeroBody && <p>{partialZeroBody}</p>}
                        {disclosure.checked.length > 0 && (
                          <p>Checked {disclosure.checked.join(", ")}.</p>
                        )}
                        {disclosureLines.map((line) => (
                          <p key={line}>{line}</p>
                        ))}
                        {disclosure.footnotes.map((line) => (
                          <p key={line}>{line}</p>
                        ))}
                        {disclosure.hasBanner && !partialZeroBody && (
                          <p>There may be shows we can't see right now.</p>
                        )}
                      </div>
                    </div>
                    <div className="mt-4 flex flex-wrap justify-center gap-2">
                      {disclosure.hasBanner && (
                        <button
                          type="button"
                          onClick={refresh}
                          disabled={eventsQuery.isFetching}
                          aria-busy={eventsQuery.isFetching}
                          className="rounded-full bg-[#1db954] px-5 py-2 text-sm font-bold text-black transition hover:bg-[#1ed760] disabled:opacity-50"
                        >
                          Try again
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setLocationOpen(true)}
                        className="rounded-full border border-[#727272] px-5 py-2 text-sm font-bold transition hover:border-white"
                      >
                        Change city
                      </button>
                    </div>
                  </div>
                ) : events.length === 0 ? (
                  <div className="rounded-lg bg-[#1f1f1f] p-6 text-center">
                    <img
                      src="/mascot-shrug.png"
                      width={128}
                      height={128}
                      loading="lazy"
                      decoding="async"
                      alt="Encore mascot, a chibi girl in green headphones, shrugging"
                      className="mx-auto mb-3 h-32 w-32 rounded-2xl"
                    />
                    {/* Tier-1 honest copy (§6.2): claim only the search
                        that happened — never non-existence. */}
                    <p className="font-bold">
                      {emptyCopy
                        ? emptyCopy.headline
                        : filtersEmptiedMatches
                        ? "No matches with those filters."
                        : rawEvents.length > 0 && disclosure.hasBanner
                          ? "No matches in the listings we could load."
                          : queryApplied
                          ? `No matches for “${artistQuery}” near ${place.city} yet.`
                          : filtersActive
                            ? "No shows match those filters."
                            : `No shows found near ${place.city} for all dates.`}
                    </p>
                    <p className="mt-1 text-sm text-[#b3b3b3]">
                      {emptyCopy
                        ? emptyCopy.sub
                        : filtersEmptiedMatches
                        ? [
                            maxPrice !== null
                              ? "Your price filter may be hiding a match — some listings have no price yet."
                              : "",
                            festivalsOnly ? "Festivals-only is on." : "",
                            selectedGenres.length > 0
                              ? `No ${selectedGenres.join(" / ")} shows match${!includeUnknownGenre && unknownGenreShows > 0 ? ` — ${unknownGenreShows} show${unknownGenreShows === 1 ? "" : "s"} without genre data ${unknownGenreShows === 1 ? "is" : "are"} hidden` : ""}.`
                              : "",
                          ]
                            .filter(Boolean)
                            .join(" ")
                        : queryApplied
                          ? emptySearchSubcopy
                          : filtersActive
                            ? "Loosen a filter or two to see more listings."
                            : "Try a wider date range or a nearby city — new listings are added as sources update."}
                      {!emptyCopy?.disclosureInSub && disclosure.banner.length > 0
                        ? ` ${disclosure.banner.join(" ")}`
                        : ""}
                      {disclosure.footnotes.length > 0
                        ? ` ${disclosure.footnotes.join(" ")}`
                        : ""}
                    </p>
                    <div className="mt-4 flex flex-wrap justify-center gap-2">
                      {emptyCopy ? (
                        <>
                          <button
                            type="button"
                            onClick={clearFilters}
                            className="rounded-full bg-white px-5 py-2 text-sm font-bold text-black transition hover:scale-[1.03]"
                          >
                            {emptyCopy.clearLabel}
                          </button>
                          {emptyCopy.showRetry && (
                            <button
                              type="button"
                              onClick={refresh}
                              disabled={eventsQuery.isFetching}
                              aria-busy={eventsQuery.isFetching}
                              className="rounded-full bg-[#1db954] px-5 py-2 text-sm font-bold text-black transition hover:bg-[#1ed760] disabled:opacity-50"
                            >
                              {eventsQuery.isFetching ? "Trying again…" : "Try again"}
                            </button>
                          )}
                        </>
                      ) : filtersEmptiedMatches ? (
                        <button
                          type="button"
                          onClick={clearFilters}
                          className="rounded-full bg-white px-5 py-2 text-sm font-bold text-black transition hover:scale-[1.03]"
                        >
                          Clear filters
                        </button>
                      ) : queryApplied ? (
                        <>
                          <button
                            type="button"
                            onClick={clearFilters}
                            className="rounded-full bg-white px-5 py-2 text-sm font-bold text-black transition hover:scale-[1.03]"
                          >
                            Clear search and filters
                          </button>
                          {datePreset !== "all" && (
                            <button
                              type="button"
                              onClick={() => {
                                setDatePreset("all");
                                setCustomStart("");
                                setCustomEnd("");
                              }}
                              className="rounded-full border border-[#727272] px-5 py-2 text-sm font-bold transition hover:border-white"
                            >
                              All dates
                            </button>
                          )}
                        </>
                      ) : filtersActive ? (
                        <button
                          type="button"
                          onClick={clearFilters}
                          className="rounded-full bg-white px-5 py-2 text-sm font-bold text-black transition hover:scale-[1.03]"
                        >
                          Clear all filters
                        </button>
                      ) : genuineEmpty ? (
                        <button
                          type="button"
                          onClick={() => {
                            const today = new Date();
                            const end = new Date(today);
                            end.setDate(end.getDate() + 30);
                            setCustomStart(isoOf(today));
                            setCustomEnd(isoOf(end));
                            setDatePreset("custom");
                          }}
                          className="rounded-full bg-[#1db954] px-5 py-2 text-sm font-bold text-black transition hover:bg-[#1ed760]"
                        >
                          See the next 30 days
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => setLocationOpen(true)}
                        className="rounded-full border border-[#727272] px-5 py-2 text-sm font-bold transition hover:border-white"
                      >
                        Change city
                      </button>
                    </div>
                    {genuineEmpty && sourceStatusDetail("justify-center")}
                  </div>
                ) : (
                  <>
                    <h2 className="sr-only font-bold tracking-tight sm:not-sr-only sm:text-2xl">
                      {festivalsOnly ? "Festivals" : "Upcoming shows"}
                    </h2>
                    {isMobile && !provisionalCount && (
                      <p className="sr-only">
                        {loading.countText ?? countLine}
                      </p>
                    )}
                    <p className={`mt-0.5 text-sm text-[#b3b3b3] ${provisionalCount ? "" : "hidden md:block"}`}>
                      {loading.countText ?? countLine}
                      {!loading.suppressCityClaims && header.throughEligible && events.length > 0
                        ? ` · through ${fmtDate(events.reduce((m, e) => (e.date > m ? e.date : m), events[0]?.date ?? ""))}`
                        : ""}
                      {!loading.suppressCityClaims ? header.sourcesLine : ""}
                      {!loading.suppressCityClaims && !provisionalCount && !disclosure.hasBanner ? header.floorClause : ""}
                    </p>
                    {reserve?.sentence && (
                      <p className="mt-0.5 text-xs leading-snug text-[#b3b3b3] sm:text-sm">
                        {reserve.sentence}
                      </p>
                    )}
                    {/* §6.3: truncation count + coverage note. Found
                        matches do not prove completeness. */}
                    {searchCount && !loading.isPlaceholder && (
                      <p className="mt-0.5 text-sm text-[#b3b3b3]">{searchCount}</p>
                    )}
                    {searchCoverage && !loading.isPlaceholder && (
                      <p className="mt-0.5 text-xs text-[#8a8a8a]">{searchCoverage}</p>
                    )}
                    {!loading.isPlaceholder &&
                      ((partialBanner || disclosureLines.length > 0) ||
                        disclosure.footnotes.length > 0) && (
                      <div className="mt-2 rounded-lg bg-[#1f1f1f] p-3 text-sm text-[#b3b3b3]">
                        <div
                          key={`${eventsQuery.dataUpdatedAt}:${unreachableNames.join(",")}`}
                          role="status"
                          aria-atomic="true"
                        >
                          {(partialBanner || disclosureLines.length > 0) && (
                            <>
                              <p className="font-bold text-white">
                                {provisionalCount ? "Some shows may be missing" : (partialBanner ?? "Some shows may be missing")}
                              </p>
                              {disclosureLines.map((line) => (
                                <p key={line}>{line}</p>
                              ))}
                              <button
                                type="button"
                                onClick={refresh}
                                disabled={eventsQuery.isFetching}
                                aria-busy={eventsQuery.isFetching}
                                className="mt-2 rounded-full border border-[#727272] px-4 py-1.5 text-xs font-bold text-white transition hover:border-white disabled:opacity-50"
                              >
                                Try again
                              </button>
                            </>
                          )}
                          {disclosure.footnotes.map((line) => (
                            <p key={line}>{line}</p>
                          ))}
                        </div>
                        {sourceStatusDetail()}
                      </div>
                    )}
                    <div className="mt-3 flex items-center gap-2" role="group" aria-label="Browse view">
                      <Chip active={browseMode==="cards"} onClick={()=>{setBrowseMode("cards");try{localStorage.setItem("encore-browse-mode","cards")}catch{}}}>Cards</Chip>
                      <Chip active={browseMode==="calendar"} onClick={()=>{setBrowseMode("calendar");try{localStorage.setItem("encore-browse-mode","calendar")}catch{}}}><CalendarDays size={14} className="mr-1 inline" />Calendar list · all venues</Chip>
                      <Chip active={browseMode==="grid30"} onClick={()=>{setBrowseMode("grid30");try{localStorage.setItem("encore-browse-mode","grid30")}catch{}}}>30 days</Chip>
                    </div>
                    {browseMode==="grid30" ? (()=>{ const start=addDaysIso(phoenixTodayIso(),gridOffset); const days=Array.from({length:30},(_,i)=>addDaysIso(start,i)); const sel=gridDay && days.includes(gridDay)?gridDay:null; const selEvents=sel?dayEvents(events,sel):[]; return (
                      <div className="mt-2" aria-label="30 day concert calendar">
                        <div className="flex items-center justify-between gap-2 py-2">
                          <button type="button" disabled={gridOffset===0} onClick={()=>{setGridOffset(o=>Math.max(0,o-30));setGridDay(null)}} className="rounded-full border border-[#727272] px-3 py-1.5 text-xs font-bold disabled:opacity-40">Previous 30</button>
                          <span className="text-sm font-extrabold">{fmtDate(days[0])} – {fmtDate(days[29])}</span>
                          <button type="button" onClick={()=>{setGridOffset(o=>o+30);setGridDay(null)}} className="rounded-full border border-[#727272] px-3 py-1.5 text-xs font-bold">Next 30</button>
                        </div>
                        <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-7">
                          {days.map(iso=>{ const list=dayEvents(events,iso); const fest=list.some(e=>e.isFestival); const [yy=1970,mm=1,dd=1]=iso.split("-").map(Number); const dt=new Date(yy,mm-1,dd); return (
                            <button key={iso} type="button" onClick={()=>setGridDay(sel===iso?null:iso)} aria-pressed={sel===iso} aria-label={`${fmtDate(iso)}, ${list.length} shows`}
                              className={`min-h-[64px] rounded-lg p-1.5 text-left transition ${sel===iso?"bg-[#1db954] text-black":list.length?"bg-[#282828] hover:bg-[#333]":"bg-[#181818] text-[#8a8a8a]"}`}>
                              <span className="block text-[10px] font-bold uppercase">{dt.toLocaleDateString("en-US",{weekday:"short"})}</span>
                              <span className="block text-base leading-tight font-extrabold">{dd}</span>
                              <span className="block text-[11px] font-medium">{list.length?`${list.length} show${list.length===1?"":"s"}`:"—"}{fest?" ●":""}</span>
                            </button>);})}
                        </div>
                        {sel && (
                          <section aria-label={fmtDate(sel)} className="mt-3">
                            <h3 className="py-2 text-sm font-extrabold">{fmtDate(sel)} <span className="font-medium text-[#b3b3b3]">· {selEvents.length} show{selEvents.length===1?"":"s"}</span></h3>
                            {selEvents.length===0 ? <p className="py-3 text-sm text-[#b3b3b3]">No shows this day with your current filters.</p> : (
                            <ul className="divide-y divide-white/10">
                              {selEvents.map(e=>(
                                <li key={e.id} className="flex items-center gap-3 py-3">
                                  <button type="button" onClick={()=>playCard(e)} onPointerDown={()=>prefetchArtistIntent(e.artist)} aria-label={`Play ${e.artist}`} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#1db954] text-black">
                                    {nowPlaying?.event.id===e.id && nowPlaying.playing ? <Pause size={18} fill="currentColor"/> : cardLoadingId===e.id ? <RefreshCw size={18} className="animate-spin"/> : <Play size={18} fill="currentColor" className="ml-0.5"/>}
                                  </button>
                                  <button type="button" onClick={()=>setOpenEvent(e)} className="min-w-0 flex-1 text-left">
                                    <span className="block truncate font-bold">{e.artist}{e.isFestival?" · Festival":""}</span>
                                    <span className="block truncate text-sm text-[#b3b3b3]">{fmtTime(e.time)?`${fmtTime(e.time)} · `:""}{venueLabel(e)}{e.city?` · ${e.city}`:""}{e.price?` · ${e.priceFrom?"from ":""}${fmtPrice(e.price)}`:""}</span>
                                    <span className="block text-xs text-[#1db954]">Tap show to hear the lineup</span>
                                  </button>
                                  <button type="button" onClick={()=>toggleSaved.mutate(e)} aria-label={isSavedEvent(e)?`Unsave ${e.artist}`:`Save ${e.artist}`} className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-full text-[#b3b3b3]"><Heart size={19} fill={isSavedEvent(e)?"#1db954":"none"} className={isSavedEvent(e)?"text-[#1db954]":""}/></button>
                                </li>
                              ))}
                            </ul>)}
                          </section>
                        )}
                      </div>);})() : browseMode==="calendar" ? (
                      <div className="mt-2" aria-label="Concert calendar, all venues">
                        {Object.entries([...events].sort((a,b)=>a.date.localeCompare(b.date)||String(a.time??"").localeCompare(String(b.time??""))).reduce<Record<string,ConcertEvent[]>>((acc,e)=>{const dates=[e.date];if(e.isFestival&&e.endDate&&e.endDate>e.date&&(Date.parse(e.endDate)-Date.parse(e.date))/86400000<=14){for(let d=addDaysIso(e.date,1);d<=e.endDate;d=addDaysIso(d,1))dates.push(d)}for(const d of dates)(acc[d]??=[]).push(e);return acc},{})).sort(([a],[b])=>a.localeCompare(b)).map(([date,dayEvents])=>(
                          <section key={date} aria-label={fmtDate(date)}>
                            <h3 className="sticky top-0 z-10 -mx-1 bg-[#121212]/95 px-1 py-2 text-sm font-extrabold backdrop-blur">{fmtDate(date)} <span className="font-medium text-[#b3b3b3]">· {dayEvents.length} show{dayEvents.length===1?"":"s"}</span></h3>
                            <ul className="divide-y divide-white/10">
                              {dayEvents.map(e=>(
                                <li key={e.id} className="flex items-center gap-3 py-3">
                                  <button type="button" onClick={()=>playCard(e)} onPointerDown={()=>prefetchArtistIntent(e.artist)} aria-label={`Play ${e.artist}`} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#1db954] text-black">
                                    {nowPlaying?.event.id===e.id && nowPlaying.playing ? <Pause size={18} fill="currentColor"/> : cardLoadingId===e.id ? <RefreshCw size={18} className="animate-spin"/> : <Play size={18} fill="currentColor" className="ml-0.5"/>}
                                  </button>
                                  <button type="button" onClick={()=>setOpenEvent(e)} className="min-w-0 flex-1 text-left">
                                    <span className="block truncate font-bold">{e.artist}{e.isFestival?" · Festival":""}</span>
                                    <span className="block truncate text-sm text-[#b3b3b3]">{fmtTime(e.time)?`${fmtTime(e.time)} · `:""}{venueLabel(e)}{e.city?` · ${e.city}`:""}{e.price?` · ${e.priceFrom?"from ":""}${fmtPrice(e.price)}`:""}</span>
                                    <span className="block text-xs text-[#1db954]">Tap show to hear the lineup</span>
                                  </button>
                                  <button type="button" onClick={()=>toggleSaved.mutate(e)} aria-label={isSavedEvent(e)?`Unsave ${e.artist}`:`Save ${e.artist}`} className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-full text-[#b3b3b3]"><Heart size={19} fill={isSavedEvent(e)?"#1db954":"none"} className={isSavedEvent(e)?"text-[#1db954]":""}/></button>
                                </li>
                              ))}
                            </ul>
                          </section>
                        ))}
                      </div>
                    ) : (
                    <div
                      className={`mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 ${loading.dimGrid ? "opacity-60" : ""}`}
                    >
                      {events.slice(0, visibleCount).map((e, i) => (
                        <EventCard
                          key={e.id}
                          event={e}
                          imageMap={imageMap}
                          genre={anyProviderOn(providersSeen) ? genreMap[e.artist] : undefined} artwork={anyProviderOn(providersSeen) ? metaArtMap[e.artist] : undefined} providers={providersSeen}
                          anchorLabel={place.label}
                          priority={i < 4}
                          venueMatch={
                            queryApplied &&
                            artistMatchTier(e, effectiveQuery) === 2
                          }
                          saved={isSavedEvent(e)}
                          loading={cardLoadingId === e.id}
                          playingThis={Boolean(
                            nowPlaying?.event.id === e.id &&
                              nowPlaying.label === `${e.artist} sampler` &&
                              nowPlaying.playing,
                          )}
                          onPlay={() => playCard(e)}
                          onPrefetch={() => prefetchArtistIntent(e.artist)}
                          onOpen={() => setOpenEvent(e)}
                          onToggleSaved={() => toggleSaved.mutate(e)}
                        />
                      ))}
                    </div>
                    )}
                    {browseMode!=="grid30" && events.length > visibleCount && (
                      <div className="mt-6 text-center">
                        <button
                          type="button"
                          onClick={() => setVisibleCount((c) => c + 36)}
                          className="rounded-full border border-[#727272] px-6 py-2.5 text-sm font-bold transition hover:border-white"
                        >
                          Show more shows ({events.length - visibleCount} left)
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>

              <section aria-label="Email alerts signup" className="mt-10">
                <button
                  type="button"
                  onClick={() =>
                    openEmailSignup({
                      generic: true,
                      artist: savedEvents[0]?.artist,
                      venue:
                        savedEvents[0]?.venue &&
                        !isPlaceholderVenue(savedEvents[0].venue)
                          ? savedEvents[0].venue.trim()
                          : null,
                    })
                  }
                  className="flex w-full items-center gap-3 rounded-xl bg-[#1db954]/15 px-4 py-3 text-left ring-1 ring-[#1db954]/50 transition hover:bg-[#1db954]/25"
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1db954] text-black">
                    <Mail size={20} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-extrabold">Never miss a show near {place.city}</span>
                    <span className="block text-sm text-[#b3b3b3]">
                      Free email alerts for artists and venues you heart: current
                      dates right away, new-date alerts, and a weekly reminder when your favorites have upcoming dates.
                      One confirmation email first — no spam, unsubscribe anytime.
                    </span>
                  </span>
                  <span className="shrink-0 rounded-full bg-[#1db954] px-4 py-2 text-sm font-bold text-black">
                    {emailAlertsOn ? "Add more" : "Sign up"}
                  </span>
                </button>
              </section>

              <footer className="mt-10 border-t border-[#2a2a2a] pt-4 pb-2 text-xs leading-relaxed text-[#8a8a8a]">
                <p className="mb-2 flex items-center gap-3">
                  <img
                    src="/mascot-badge.png"
                    width={48}
                    height={48}
                    loading="lazy"
                    decoding="async"
                    alt="Encore mascot, a chibi girl in green headphones, pressing a glowing green play button"
                    className="h-12 w-12 rounded-full"
                  />
                  <span className="text-sm font-bold text-white">
                    Music by the people for the people
                  </span>
                </p>
                {isMobile && !provisionalCount && events.length > 0 && (
                  <p className="mb-1">
                    {loading.countText ?? countLine}
                    {!loading.suppressCityClaims && header.throughEligible && events.length > 0
                      ? ` · through ${fmtDate(events.reduce((m, e) => (e.date > m ? e.date : m), events[0]?.date ?? ""))}`
                      : ""}
                    {!loading.suppressCityClaims ? header.sourcesLine : ""}
                    {!loading.suppressCityClaims && !disclosure.hasBanner ? header.floorClause : ""}
                  </p>
                )}
                <p>
                  Show, artist, and ticket information comes from third-party sources (Songkick,
                  Eventbrite, StubHub, JamBase, Dice, TicketWeb, and venue calendars; listed prices via Dice,
                  lowest resale prices via Vivid Seats
                  {providerCopy(providersSeen).homeFooter
                    ? `; ${providerCopy(providersSeen).homeFooter}`
                    : ""}
                  ) and may change. Confirm date, price, and availability
                  on the seller's site before buying.
                  {anyAffiliate(AFFILIATE_CONFIG)
                    ? " Some ticket links are paid links — Encore may earn a commission at no extra cost to you."
                    : " Encore is not affiliated with Spotify, artists, venues, or ticket sellers."}
                  {!loading.suppressCityClaims && eventsQuery.data?.fetchedAt && fmtAsOf(eventsQuery.data.fetchedAt)
                    ? ` Listings as of ${fmtAsOf(eventsQuery.data.fetchedAt)}.`
                    : ""}
                </p>
                <p className="mt-1">Location search © OpenStreetMap contributors.</p>
                <p className="mt-1">
                  Concerts in{" "}
                  <a href="/phoenix" className="underline hover:text-white">Phoenix</a>
                  {" · "}
                  <a href="/louisville" className="underline hover:text-white">Louisville</a>
                  {" · "}
                  <a href="/denver" className="underline hover:text-white">Denver</a>
                  {" · "}
                  <a href="/tucson" className="underline hover:text-white">Tucson</a>
                  {" · "}
                  <a href="/cincinnati" className="underline hover:text-white">Cincinnati</a>
                  {" · "}
                  <a href="/colorado-springs" className="underline hover:text-white">Colorado Springs</a>
                  {" · "}
                  <a href="/albuquerque" className="underline hover:text-white">Albuquerque</a>
                  {" · "}
                  <a href="/portland" className="underline hover:text-white">Portland</a>
                  {" · "}
                  <a href="/atlanta" className="underline hover:text-white">Atlanta</a>
                  {" · "}
                  <a href="/philadelphia" className="underline hover:text-white">Philadelphia</a>
                  {" · "}
                  <a href="/washington-dc" className="underline hover:text-white">Washington</a>
                  {" · "}
                  <a href="/phoenix/tonight" className="underline hover:text-white">Phoenix tonight</a>
                </p>
                <SocialLinks />
                <p className="mt-1">
                  <a href="/privacy" className="underline hover:text-white">Privacy</a>
                  {" · "}
                  <a href="/terms" className="underline hover:text-white">Terms</a>
                  {" · "}
                  <a href="/disclosure" className="underline hover:text-white">Affiliate disclosure</a>
                  {" · "}
                  <a href="/submit" className="underline hover:text-white">Submit a show</a>
                </p>
                <p className="mt-1">Encore · build {ENCORE_BUILD}</p>
                {eventsQuery.data ? (
                  /^encore-\d{8}-[0-9a-f]{12}$/.test(eventsQuery.data.buildId ?? "") ? (
                    eventsQuery.data.buildId !== ENCORE_BUILD ? (
                      <p className="mt-1">Server build {eventsQuery.data.buildId} differs — reload to update.</p>
                    ) : null
                  ) : (
                    <p className="mt-1">Server build unknown — reload to update.</p>
                  )
                ) : null}
              </footer>
            </section>
          )}
        </div>
      </main>

      {/* Docked native player: artwork + transport for previews, official
          embed for SoundCloud/Bandcamp full tracks. Sound stays on-site. */}
      <audio
        ref={audioRef}
        preload="none"
        onPlaying={(e) => {
          // Confirmed sound resets the dead-track failure streak
          // and both stall clocks.
          skipCountRef.current = 0;
          const now = Date.now();
          audibleClockRef.current = {
            ...audibleClockRef.current,
            at: now,
            currentTime: e.currentTarget.currentTime,
          };
          loadClockRef.current = { ...loadClockRef.current, at: now };
          setNowPlaying((np) =>
            np && !embedMode(np.tracks[np.index]) ? { ...np, playing: true } : np,
          );
          // A stale "Buffering…" beside a Playing state word contradicts
          // itself (and costs a stack row); real playback clears it.
          // Same for a skip disclosure once the next track sounds.
          setPlayerNote((note) =>
            note === "Buffering…" || note?.includes("skipped to the next track")
              ? null
              : note,
          );
        }}
        onWaiting={() => setPlayerNote("Buffering…")}
        onProgress={(e) => {
          // Buffered range growing = load progress; the watchdog
          // never skips a track that is still downloading.
          const a = e.currentTarget;
          try {
            if (a.buffered.length > 0) {
              const end = a.buffered.end(a.buffered.length - 1);
              if (end > loadClockRef.current.bufferedEnd + 0.25)
                loadClockRef.current = {
                  ...loadClockRef.current,
                  at: Date.now(),
                  bufferedEnd: end,
                };
            }
          } catch {
            // buffered can throw mid-seek on some engines; nicety only
          }
        }}
        onCanPlay={() => {
          loadClockRef.current = { ...loadClockRef.current, at: Date.now() };
        }}
        onEnded={() => {
          skipCountRef.current = 0;
          advance(1);
        }}
        onError={handleAudioError}
        onTimeUpdate={(e) => {
          const a = e.currentTarget;
          if (a.currentTime > audibleClockRef.current.currentTime + 0.2)
            audibleClockRef.current = {
              ...audibleClockRef.current,
              at: Date.now(),
              currentTime: a.currentTime,
            };
          setProgress({
            current: a.currentTime,
            duration:
              Number.isFinite(a.duration) && a.duration > 0
                ? a.duration
                : (currentTrack?.durationSec ?? 30),
          });
        }}
        onPause={() =>
          setNowPlaying((np) =>
            np && !embedMode(np.tracks[np.index]) && np.playing
              ? { ...np, playing: false }
              : np,
          )
        }
      />
      {updatesPrompt && (
        <div
          role="dialog"
          aria-label="Email alerts signup"
          style={{
            bottom: dockOpen
              ? "calc(var(--encore-stack-h) + var(--encore-dock-h) + 12px)"
              : "calc(var(--encore-stack-h) + 12px)",
          }}
          className="fixed right-2 left-2 z-[80] mx-auto max-h-[calc(100dvh-var(--encore-stack-h)-24px)] w-[min(26rem,calc(100vw-1rem))] overflow-y-auto rounded-2xl bg-[#282828] px-4 py-4 text-sm shadow-2xl ring-2 ring-[#1db954] md:right-4 md:left-auto md:mx-0"
        >
          <div className="flex items-start gap-2">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1db954] text-black">
              <Mail size={20} />
            </span>
            <p className="min-w-0 flex-1 text-base font-extrabold">
              {updatesPrompt.generic
                ? "Get email alerts"
                : updatesPrompt.saved
                  ? `Saved! Get email alerts for ${updatesPrompt.artist}${updatesPrompt.venue ? ` / ${updatesPrompt.venue}` : ""}?`
                  : `Get email alerts for ${updatesPrompt.artist}${updatesPrompt.venue ? ` / ${updatesPrompt.venue}` : ""}?`}
            </p>
            <button
              type="button"
              aria-label="No thanks"
              onClick={() => setUpdatesPrompt(null)}
              className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-full text-[#b3b3b3] hover:text-white"
            >
              <X size={18} />
            </button>
          </div>
          <p className="mt-1 text-sm text-[#b3b3b3]">
            We will email you to confirm, then send the current
            upcoming dates right away, new-date alerts when{" "}
            {updatesPrompt.generic
              ? "they announce near " + updatesPrompt.city
              : updatesScope === "venue" && updatesPrompt.venue
                ? `venue ${updatesPrompt.venue} announces a show`
                : updatesScope === "both" && updatesPrompt.venue
                  ? `artist ${updatesPrompt.artist} or venue ${updatesPrompt.venue} announces near ${updatesPrompt.city}`
                  : `artist ${updatesPrompt.artist} announces near ${updatesPrompt.city}`}
            , and a weekly reminder when your favorites have upcoming dates. No spam,
            unsubscribe anytime.
          </p>
          {!updatesPrompt.generic && updatesPrompt.venue && (
            <div className="mt-3 flex gap-1.5" role="group" aria-label="Updates for">
              {(
                [
                  ["artist", `Artist: ${updatesPrompt.artist}`],
                  ["venue", `Venue: ${updatesPrompt.venue}`],
                  ["both", "Both"],
                ] as const
              ).map(([scope, label]) => (
                <button
                  key={scope}
                  type="button"
                  aria-pressed={updatesScope === scope}
                  onClick={() => setUpdatesScope(scope)}
                  className={`min-h-11 max-w-[11rem] truncate rounded-full px-3 py-2 text-sm font-bold transition ${
                    updatesScope === scope
                      ? "bg-white text-black"
                      : "bg-white/10 text-white hover:bg-white/20"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <form
            className="mt-3 flex flex-col gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (updatesBusy) return;
              const artist = (updatesPrompt.generic ? updatesArtist : updatesPrompt.artist).trim();
              const venue = (updatesPrompt.generic ? updatesVenue : updatesPrompt.venue ?? "").trim() || null;
              if (!artist && !venue) {
                setUpdatesError("Type an artist or a venue first.");
                return;
              }
              const scope = updatesPrompt.generic
                ? artist && venue
                  ? "both"
                  : venue
                    ? "venue"
                    : "artist"
                : venue
                  ? updatesScope
                  : "artist";
              setUpdatesBusy(true);
              setUpdatesError(null);
              try {
                const res = await fetch("/api/saved?updates=subscribe", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    email: updatesEmail.trim(),
                    scope,
                    artist: artist || null,
                    venue,
                    city: updatesPrompt.city,
                    state: updatesPrompt.state,
                    s: sourceBucket(),
                  }),
                });
                if (!res.ok) {
                  setUpdatesError(
                    res.status === 400
                      ? "That email address doesn't look right — check it and try again."
                      : res.status === 429
                        ? "Too many signups just now — wait a bit and try again."
                        : res.status === 503
                          ? "Email alerts aren't available right now — try again later."
                          : "That didn't save on our end — try again in a moment.",
                  );
                  return;
                }
                recordSignup(artist, venue, scope);
                setEmailAlertsOn(true);
                setUpdatesPrompt(null);
                const picked = [
                  scope !== "venue" && artist ? `artist ${artist}` : null,
                  scope !== "artist" && venue ? `venue ${venue}` : null,
                ].filter(Boolean).join(" and ");
                setToast(
                  `Almost there — check your email to confirm, and check junk or spam if it is not in your inbox. You will get updates for ${picked} near ${updatesPrompt.city}.`,
                );
                setSharePrompt(updatesPrompt.city);
              } catch {
                setUpdatesError("Couldn't reach Encore — check your connection and try again.");
              } finally {
                setUpdatesBusy(false);
              }
            }}
          >
            {updatesPrompt.generic && (
              <>
                <label className="block">
                  <span className="mb-1 block px-2 text-sm font-bold">
                    Artist <span className="font-medium text-[#b3b3b3]">(optional if you add a venue)</span>
                  </span>
                  <input
                    type="text"
                    autoComplete="off"
                    placeholder="Artist name, like Khruangbin"
                    aria-label="Artist for email alerts"
                    value={updatesArtist}
                    onChange={(e) => setUpdatesArtist(e.target.value)}
                    className="min-h-11 w-full rounded-full bg-white/10 px-4 py-2.5 text-base text-white placeholder:text-[#8a8a8a] outline-none ring-[#1db954] focus:ring-2"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block px-2 text-sm font-bold">
                    Venue <span className="font-medium text-[#b3b3b3]">(optional if you add an artist)</span>
                  </span>
                  <input
                    type="text"
                    autoComplete="off"
                    placeholder="Venue name, like The Van Buren"
                    aria-label="Venue for email alerts"
                    value={updatesVenue}
                    onChange={(e) => setUpdatesVenue(e.target.value)}
                    className="min-h-11 w-full rounded-full bg-white/10 px-4 py-2.5 text-base text-white placeholder:text-[#8a8a8a] outline-none ring-[#1db954] focus:ring-2"
                  />
                </label>
                {(updatesArtist.trim() || updatesVenue.trim()) && (
                  <p className="px-2 text-sm text-[#b3b3b3]" aria-live="polite">
                    You will get updates for{" "}
                    {[
                      updatesArtist.trim() ? `artist ${updatesArtist.trim()}` : null,
                      updatesVenue.trim() ? `venue ${updatesVenue.trim()}` : null,
                    ].filter(Boolean).join(" and ")}{" "}
                    near {updatesPrompt.city}.
                  </p>
                )}
              </>
            )}
            <label className="block">
              <span className="mb-1 block px-2 text-sm font-bold">Email</span>
              <input
              type="email"
              required
              autoComplete="email"
              inputMode="email"
              placeholder="you@email.com"
              aria-label="Email for updates"
              aria-invalid={Boolean(updatesError)}
              aria-describedby={updatesError ? "updates-signup-error" : undefined}
              value={updatesEmail}
              onChange={(e) => setUpdatesEmail(e.target.value)}
              className="min-h-11 w-full rounded-full bg-white/10 px-4 py-2.5 text-base text-white placeholder:text-[#8a8a8a] outline-none ring-[#1db954] focus:ring-2"
              />
            </label>
            <button
              type="submit"
              disabled={updatesBusy}
              className="min-h-11 w-full rounded-full bg-[#1db954] px-4 py-2.5 text-base font-extrabold text-black transition hover:bg-[#1ed760] disabled:opacity-50"
            >
              {updatesBusy ? "Signing up…" : "Sign me up"}
            </button>
          </form>
          {updatesError && (
            <p id="updates-signup-error" role="alert" className="mt-1.5 text-sm text-[#f15e6c]">
              {updatesError}
            </p>
          )}
          <button
            type="button"
            onClick={() => setUpdatesPrompt(null)}
            className="mt-1 min-h-11 px-2 text-sm font-medium text-[#b3b3b3] hover:text-white"
          >
            No thanks
          </button>
        </div>
      )}
      {sharePrompt && !updatesPrompt && (
        <div role="status" className="fixed right-2 bottom-24 z-50 flex w-[min(22rem,calc(100vw-1rem))] items-center gap-2 rounded-xl bg-[#282828] px-4 py-3 text-sm shadow-2xl ring-1 ring-[#1db954]/60 md:right-4">
          <p className="min-w-0 flex-1">Know someone who picks shows by flyer alone? Send them Encore.</p>
          <button type="button" className="shrink-0 rounded-full bg-[#1db954] px-3 py-2 font-bold text-black"
            onClick={() => { setSharePrompt(null); void shareLink({ title: "Encore — hear the lineup before you buy the ticket", text: `Hear ${sharePrompt} concert lineups before you buy the ticket:`, url: `${window.location.origin}/?city=${encodeURIComponent(sharePrompt)}`, copiedToast: "Encore link copied — send it to anyone." }); }}>
            Share
          </button>
          <button type="button" aria-label="Dismiss share prompt" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#b3b3b3] hover:text-white" onClick={() => setSharePrompt(null)}><X size={16} /></button>
        </div>
      )}
      {toast && (
        <div
          role="status"
          style={{
            bottom: dockOpen
              ? "calc(var(--encore-stack-h) + var(--encore-dock-h) + 24px)"
              : "calc(var(--encore-stack-h) + 12px)",
          }}
          className="fixed right-2 z-50 flex w-[min(22rem,calc(100vw-1rem))] items-center gap-2 rounded-xl bg-[#282828] px-4 py-3 text-sm shadow-2xl ring-1 ring-white/15 md:right-4"
        >
          <p className="min-w-0 flex-1">{toast}</p>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#b3b3b3] hover:text-white"
          >
            <X size={16} />
          </button>
        </div>
      )}
      {dockOpen && nowPlaying && currentTrack && (
      <div
        ref={dockRef}
        style={{ bottom: "calc(var(--encore-stack-h) + var(--encore-dock-gap))" }}
        className="fixed right-2 z-40 w-[min(22rem,calc(100vw-1rem))] overflow-hidden rounded-xl bg-[#181818] shadow-2xl ring-1 ring-white/10 md:right-4"
      >
        {nowPlaying.playing ||
        isProviderSource(currentTrack.source, "soundcloud") ? (
          <iframe
            ref={embedIframeRef}
            title={`${currentTrack.title} by ${currentTrack.artist} on ${currentTrack.source}`}
            src={currentTrack.embedUrl ?? undefined}
            allow="autoplay; encrypted-media"
            referrerPolicy="no-referrer"
            onLoad={() => {
              if (isProviderSource(currentTrack.source, "soundcloud"))
                armEmbedWidget();
            }}
            onError={() => {
              // Embed document itself failed to load while it was
              // supposed to be playing: that track won't play.
              if (nowPlayingRef.current?.playing) failCurrentTrack();
            }}
            className={`w-full border-0 ${isProviderSource(currentTrack.source, "bandcamp") ? "h-[120px]" : "h-[166px]"}`}
          />
        ) : (
          <button
            type="button"
            onClick={togglePlayPause}
            className="flex h-[120px] w-full flex-col items-center justify-center gap-2 bg-[#1f1f1f] text-sm font-bold"
          >
            <Play size={28} fill="currentColor" className="text-[#1db954]" />
            Play full track on {currentTrack.source}
          </button>
        )}
        {nowPlaying.playing && embedNeedsTapKey === currentTrack.key && (
          <p className="px-3 py-2 text-xs text-[#b3b3b3]" aria-live="polite">
            {isProviderSource(currentTrack.source, "soundcloud")
              ? `Your browser blocked autoplay — tap play inside the ${currentTrack.source} player to start.`
              : `If it didn't start, tap play inside the ${currentTrack.source} player (some browsers block autoplay).`}
          </p>
        )}
      </div>
      )}

      <div ref={stackRef} className="relative z-40 shrink-0 bg-black">
        {nowPlaying && currentTrack && showTapToPlay && (
          <button
            type="button"
            onClick={() => {
              const audio = audioRef.current;
              if (audio) {
                if (!audio.src && currentTrack.audioUrl) audio.src = currentTrack.audioUrl;
                void audio.play().catch(() => {
                  setPlayerNote("Still couldn't start — tap another track.");
                  setShowTapToPlay(true);
                });
              }
              setShowTapToPlay(false);
            }}
            className="flex w-full items-center justify-center gap-2 bg-[#1db954] px-4 py-3 text-sm font-bold text-black transition hover:bg-[#1ed760]"
          >
            <Play size={17} fill="currentColor" /> Tap to play
          </button>
        )}
        {nowPlaying && currentTrack && playerNote && (
          <p className="px-3 pt-1.5 text-xs text-[#b3b3b3] sm:px-4">{playerNote}</p>
        )}
        {nowPlaying && currentTrack && !embedMode(currentTrack) && (
          <div className="flex min-h-[25px] items-center gap-2 px-3 sm:px-4">
            <span className="text-[11px] text-[#b3b3b3] tabular-nums">
              {Math.floor(progress.current / 60)}:
              {String(Math.floor(progress.current % 60)).padStart(2, "0")}
            </span>
            <input
              type="range"
              aria-label="Seek"
              aria-valuetext={`${Math.floor(progress.current / 60)}:${String(Math.floor(progress.current % 60)).padStart(2, "0")} of ${Math.floor(progress.duration / 60)}:${String(Math.floor(progress.duration % 60)).padStart(2, "0")}`}
              min={0}
              disabled={progress.duration <= 0}
              max={Math.max(1, Math.floor(progress.duration))}
              value={Math.floor(progress.current)}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (audioRef.current) audioRef.current.currentTime = v;
                setProgress((p) => ({ ...p, current: v }));
              }}
              style={
                {
                  "--seek-pct": `${progress.duration > 0 ? Math.min(100, Math.max(0, (progress.current / progress.duration) * 100)) : 0}%`,
                } as CSSProperties
              }
              className="tap tap-seek h-11 flex-1 disabled:opacity-40"
            />
            <span className="text-[11px] text-[#b3b3b3] tabular-nums">
              {Math.floor(progress.duration / 60)}:
              {String(Math.floor(progress.duration % 60)).padStart(2, "0")}
            </span>
          </div>
        )}
        {nowPlaying && currentTrack && (
        <div className="flex items-center gap-3 px-3 py-1 sm:px-4">
          {nowPlaying && currentTrack ? (
            <>
              {currentTrack.artwork && !dockArtBroken ? (
                <img
                  src={currentTrack.artwork}
                  srcSet={imageSrcSet(currentTrack.artwork, [48, 96, 144]) ?? undefined}
                  sizes="48px"
                  width={48}
                  height={48}
                  alt=""
                  decoding="async"
                  className="h-12 w-12 shrink-0 rounded object-cover"
                  onError={() => setDockArtBroken(true)}
                />
              ) : (
                <Cover event={nowPlaying.event} imageMap={imageMap} size={48} />
              )}
              <button
                type="button"
                onClick={() => setOpenEvent(nowPlaying.event)}
                className="min-w-0 flex-1 text-left"
                aria-label={`Open ${nowPlaying.event.name}`}
              >
                <span className="block truncate text-sm font-medium">
                  {currentTrack.title}
                </span>
                <span className="block truncate text-xs text-[#b3b3b3]">
                  {currentTrack.artist}
                  {currentTrack.event
                    ? ` · ${venueLabel(currentTrack.event)}`
                    : ""}{" "}
                  · {nowPlaying.index + 1} of {nowPlaying.tracks.length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => toggleSaved.mutate(nowPlaying.event)}
                aria-label={isSavedEvent(nowPlaying.event) ? "Unsave this show" : "Save this show"}
                aria-pressed={isSavedEvent(nowPlaying.event)}
                className="flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-full text-[#b3b3b3] transition hover:text-white"
              >
                <Heart
                  size={19}
                  fill={isSavedEvent(nowPlaying.event) ? "#1db954" : "none"}
                  className={isSavedEvent(nowPlaying.event) ? "text-[#1db954]" : ""}
                />
              </button>
              <button
                type="button"
                onClick={() => stepTrack(-1)}
                disabled={nowPlaying.index === 0 && !repeatQueue}
                aria-label="Previous track"
                className="hidden h-10 w-10 items-center justify-center rounded-full text-[#b3b3b3] transition hover:text-white disabled:opacity-30 sm:flex"
              >
                <SkipBack size={20} fill="currentColor" />
              </button>
              <button
                type="button"
                onClick={togglePlayPause}
                aria-label={nowPlaying.playing ? "Pause" : "Play"}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-black transition hover:scale-105"
              >
                {nowPlaying.playing ? (
                  <Pause size={20} fill="currentColor" />
                ) : (
                  <Play size={20} fill="currentColor" />
                )}
              </button>
              <button
                type="button"
                onClick={() => stepTrack(1)}
                disabled={nowPlaying.index >= nowPlaying.tracks.length - 1 && !repeatQueue}
                aria-label="Next track"
                className="flex h-10 w-10 items-center justify-center rounded-full text-[#b3b3b3] transition hover:text-white disabled:opacity-30"
              >
                <SkipForward size={20} fill="currentColor" />
              </button>
              <button
                type="button"
                onClick={() => setRepeatQueue((r) => !r)}
                aria-label="Repeat queue"
                aria-pressed={repeatQueue}
                className={`hidden h-10 w-10 items-center justify-center rounded-full transition hover:text-white sm:flex ${repeatQueue ? "text-[#1db954]" : "text-[#b3b3b3]"}`}
              >
                <Repeat size={18} />
              </button>
              <button
                type="button"
                onClick={stopPlayback}
                aria-label="Stop playback"
                className="flex h-10 w-10 items-center justify-center rounded-full text-[#b3b3b3] transition hover:text-white"
              >
                <X size={19} />
              </button>
            </>
          ) : (
            null
          )}
        </div>
        )}
        {nowPlaying && currentTrack && (
          <p className="flex flex-wrap items-center gap-x-2 px-3 text-xs text-[#b3b3b3] sm:px-4">
            <span className="shrink-0 font-bold whitespace-nowrap text-white">
              {nowPlaying.playing ? "Playing" : "Paused"}
            </span>
            <span className="shrink-0 whitespace-nowrap">
              {sourceLabel(currentTrack)}
            </span>
            <span className="min-w-0 flex-1" />
            <a
              href={currentTrack.pageUrl}
              target="_blank"
              rel="noreferrer"
              className="-mr-2 inline-flex min-h-8 shrink-0 items-center px-2 font-bold text-white underline underline-offset-4"
            >
              {currentTrack.source} ↗
            </a>
          </p>
        )}
        {nowPlaying && currentTrack && (
          <div className="px-3 pb-1 sm:px-4"><ListenMore artist={currentTrack.artist} compact /></div>
        )}
        <nav
          aria-label="Main"
          className="grid grid-cols-3 border-t border-[#1f1f1f] pb-safe md:hidden"
        >
          <button
            type="button"
            onClick={() => {
              setView("home");
              setOpenEvent(null);
              setSearchOpen(false);
              setArtistInput("");
            }}
            aria-current={view === "home" && !openEvent && !searchOpen ? "page" : undefined}
            className={`flex min-h-11 flex-col items-center gap-0.5 py-2 text-[11px] font-bold ${view === "home" && !openEvent && !searchOpen ? "text-white" : "text-[#b3b3b3]"}`}
          >
            <Home size={22} /> Home
          </button>
          <button
            type="button"
            onClick={() => {
              setView("home");
              setOpenEvent(null);
              setSearchOpen(true);
              setTimeout(() => artistSearchRef.current?.focus(), 50);
            }}
            aria-current={searchOpen && !openEvent ? "page" : undefined}
            className={`flex min-h-11 flex-col items-center gap-0.5 py-2 text-[11px] font-bold ${searchOpen && !openEvent ? "text-white" : "text-[#b3b3b3]"}`}
          >
            <Search size={22} /> Search
          </button>
          <button
            type="button"
            onClick={() => {
              setView("saved");
              setOpenEvent(null);
              setSearchOpen(false);
            }}
            aria-current={view === "saved" ? "page" : undefined}
            className={`flex flex-col items-center gap-0.5 py-2 text-[11px] font-bold ${view === "saved" ? "text-white" : "text-[#b3b3b3]"}`}
          >
            <Library size={22} /> Saved Shows
          </button>
        </nav>
        <div className="hidden pb-safe md:block" />
      </div>
      </div>

      {locationOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-3 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label="Choose location"
          onClick={() => setLocationOpen(false)}
        >
          <div
            ref={locationSheetRef}
            className="cs-fade-in max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-xl bg-[#282828] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between">
              <h2 className="text-xl font-bold">Where are you?</h2>
              <button
                type="button"
                aria-label="Close location search"
                onClick={() => setLocationOpen(false)}
                className="flex h-9 w-9 items-center justify-center rounded-full text-[#b3b3b3] transition hover:bg-[#3e3e3e] hover:text-white"
              >
                <X size={20} />
              </button>
            </div>
            <p className="mt-1 text-sm text-[#b3b3b3]">
              Search any US city or ZIP. Location is optional — without it we show{" "}
              {DEFAULT_PLACE.label}. "Use my location" sends only city-level
              coordinates (rounded to ~1 km), never stored.
            </p>
            <form
              className="mt-4 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!locationInput.trim()) {
                  setLocationError("Type a city or ZIP first — like “Chicago, IL” or “60614”.");
                  return;
                }
                geocodeMutation.mutate(locationInput.trim());
              }}
            >
              <label className="flex flex-1 items-center gap-2 rounded-full bg-[#3e3e3e] px-4 py-2 ring-1 ring-transparent focus-within:ring-white/50">
                <Search size={18} className="shrink-0 text-[#b3b3b3]" />
                <span className="sr-only">City or ZIP code</span>
                <input
                  name="query"
                  type="text"
                  autoComplete="off"
                  aria-label="City or ZIP code"
                  value={locationInput}
                  onChange={(e) => setLocationInput(e.target.value)}
                  placeholder="City, state or ZIP"
                  className="w-full bg-transparent text-sm outline-none placeholder:text-[#b3b3b3]"
                />
              </label>
              <button
                type="submit"
                disabled={geocodeMutation.isPending}
                className="rounded-full bg-[#1db954] px-5 py-2 text-sm font-bold text-black transition hover:bg-[#1ed760] disabled:opacity-50"
              >
                {geocodeMutation.isPending ? "Searching…" : "Search"}
              </button>
            </form>
            <p className="mt-2 text-xs leading-relaxed text-[#b3b3b3]">{placeNote}</p>
            {locationError && (
              <p className="mt-2 text-sm text-[#f15e6c]" role="alert">
                {locationError}
              </p>
            )}
            {locationCandidates.length > 1 && (
              <div className="mt-3">
                <p className="text-sm text-[#b3b3b3]">A few places match — which one?</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {locationCandidates.map((c) => (
                    <button
                      key={c.label}
                      type="button"
                      onClick={() => applyPlace(c, `Showing shows near ${c.label}`)}
                      className="rounded-full bg-[#3e3e3e] px-3 py-1.5 text-sm font-medium transition hover:bg-[#4a4a4a]"
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <button
              type="button"
              onClick={useMyLocation}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-full border border-[#727272] px-5 py-2.5 text-sm font-bold transition hover:border-white"
            >
              <Navigation size={16} className="text-[#1db954]" /> Use my location
            </button>
            <p className="mt-4 text-xs font-bold tracking-wide text-[#b3b3b3] uppercase">
              Popular cities
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {QUICK_CITIES.map((city) => (
                <button
                  key={city}
                  type="button"
                  onClick={() => geocodeMutation.mutate(city)}
                  className={`rounded-full px-3 py-1.5 text-sm font-medium transition ${place.label === city ? "bg-white text-black" : "bg-[#3e3e3e] hover:bg-[#4a4a4a]"}`}
                >
                  {city}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Chip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`min-h-11 shrink-0 rounded-full px-3.5 py-2 text-sm font-medium whitespace-nowrap transition ${active ? "bg-white text-black" : "bg-white/10 text-white hover:bg-white/20"}`}
    >
      {children}
    </button>
  );
}

// Photo chain: verified dynamic photo -> listing art -> iTunes album
// art -> poster fallback. A broken/blank image can never show: every
// failure advances the chain.
function Cover({
  event,
  imageMap,
  size,
  fallback,
  priority = false,
}: {
  event: ConcertEvent;
  imageMap: Record<string, string>;
  size?: number;
  fallback?: string;
  // Above-the-fold covers (first grid row, detail hero) load
  // eagerly at high priority; everything else stays lazy.
  priority?: boolean;
}) {
  const candidates = (
    event.isFestival
      ? [event.image, fallback, imageMap[event.artist]]
      : [imageMap[event.artist], event.image, fallback]
  ).filter(
    (u, i, arr): u is string => Boolean(u) && arr.indexOf(u) === i,
  );
  const [failed, setFailed] = useState(0);
  useEffect(() => setFailed(0), [event.id, candidates.length]);
  const src = candidates[failed];
  const style = size ? { width: size, height: size } : undefined;
  if (src) {
    return (
      <img
        src={src}
        srcSet={imageSrcSet(src, size ? [size, size * 2, size * 3] : [240, 360, 480, 720]) ?? undefined}
        sizes={size ? `${size}px` : "(min-width: 1280px) 240px, (min-width: 640px) 33vw, 50vw"}
        width={size ?? 480}
        height={size ?? 480}
        alt=""
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : undefined}
        decoding="async"
        style={style}
        className={`${size ? "shrink-0 rounded" : "aspect-square w-full rounded-md"} object-cover shadow-lg`}
        onError={() => setFailed((f) => f + 1)}
        onLoad={(e) => {
          // 1x1/tracking-pixel placeholders load "successfully" —
          // advance the chain instead of showing a blank box. (The
          // 135B Songkick white avatar is 300x300 and is NOT caught
          // here; the server byte-gates that shape before serving.)
          const img = e.currentTarget;
          if (img.naturalWidth <= 2 || img.naturalHeight <= 2) {
            setFailed((f) => f + 1);
          }
        }}
      />
    );
  }
  return (
    <div
      aria-hidden
      style={style}
      className={`${size ? "shrink-0 overflow-hidden rounded" : "aspect-square w-full overflow-hidden rounded-md"} shadow-lg`}
    >
      <PosterFallback name={event.artist} small={Boolean(size)} />
    </div>
  );
}

function ArtistAvatar({ artist, imageMap }: { artist: string; imageMap: Record<string, string> }) {
  const [broken, setBroken] = useState(false);
  const src = imageMap[artist];
  if (src && !broken) {
    return (
      <img
        src={src}
        srcSet={imageSrcSet(src, [32, 64, 96]) ?? undefined}
        sizes="32px"
        width={32}
        height={32}
        alt=""
        loading="lazy"
        decoding="async"
        className="h-8 w-8 shrink-0 rounded-full object-cover"
        onError={() => setBroken(true)}
        onLoad={(e) => {
          // Same 1x1-placeholder guard as Cover.
          const img = e.currentTarget;
          if (img.naturalWidth <= 2 || img.naturalHeight <= 2) setBroken(true);
        }}
      />
    );
  }
  return (
    <span aria-hidden className="block h-8 w-8 shrink-0 overflow-hidden rounded-full">
      <PosterFallback name={artist} small />
    </span>
  );
}

function EventCard({
  event,
  imageMap,
  genre,
  artwork,
  providers,
  saved,
  loading,
  playingThis,
  onPlay,
  onPrefetch,
  onOpen,
  onToggleSaved,
  venueMatch = false,
  anchorLabel,
  priority = false,
}: {
  priority?: boolean;
  event: ConcertEvent;
  venueMatch?: boolean;
  anchorLabel?: string;
  imageMap: Record<string, string>;
  genre?: string;
  artwork?: string;
  providers?: ProviderFlags | null;
  saved: boolean;
  loading: boolean;
  playingThis: boolean;
  onPlay: () => void;
  onPrefetch?: () => void;
  onOpen: () => void;
  onToggleSaved: () => void;
}) {
  const time = fmtTime(event.time);
  const lineupCount = event.artists?.length ?? 0;
  // All-off/unknown: no green promise that can only toast. Loading and
  // playing keep the FAB — it is the cancel/pause control then.
  const showPlayFab = anyProviderOn(providers) || loading || playingThis;
  return (
    <article className="group relative rounded-lg bg-[#181818] p-3 transition hover:bg-[#282828]">
      <div className="relative">
        <button
          type="button"
          onClick={onOpen}
          aria-label={`Open ${event.name} at ${venueLabel(event)} on ${fmtDate(event.date)}`}
          className="block w-full text-left"
        >
          <Cover event={event} imageMap={imageMap} fallback={artwork} priority={priority} />
        </button>
        {showPlayFab && (
        <button
          type="button"
          onClick={onPlay}
          onPointerDown={onPrefetch}
          onMouseEnter={onPrefetch}
          aria-label={
            loading
              ? `Loading ${event.name} — tap to cancel`
              : playingThis
                ? `Pause ${event.name}`
                : providerCopy(providers ?? null).playAria(
                    event.isFestival
                      ? `Play ${event.name} Lineup Mix`
                      : `Play ${event.artist} sampler`,
                  )
          }
          aria-busy={loading}
          className="absolute right-2 bottom-2 flex h-11 w-11 items-center justify-center rounded-full bg-[#1db954] text-black shadow-xl transition hover:scale-105 hover:bg-[#1ed760]"
        >
          {loading ? (
            <Disc3 size={20} className="animate-spin" />
          ) : playingThis ? (
            <Pause size={20} fill="currentColor" />
          ) : (
            <Play size={20} fill="currentColor" />
          )}
        </button>
        )}
        <button
          type="button"
          onClick={onToggleSaved}
          aria-label={saved ? `Remove ${event.artist} from Saved Shows` : `Save ${event.artist} to Saved Shows`}
          aria-pressed={saved}
          className="absolute top-1 right-1 z-10 flex h-11 w-11 touch-manipulation items-center justify-center rounded-full bg-black/60 backdrop-blur transition hover:scale-105"
        >
          <Heart
            size={18}
            className={saved ? "text-[#1db954]" : "text-white"}
            fill={saved ? "currentColor" : "none"}
          />
        </button>
        {event.soldOut ? (
          <span className="absolute top-2 left-2 rounded-full bg-white px-2 py-0.5 text-[11px] font-bold text-black">
            SOLD OUT
          </span>
        ) : event.isFestival ? (
          <span className="absolute top-2 left-2 rounded-full bg-[#1db954] px-2 py-0.5 text-[11px] font-bold text-black">
            FESTIVAL
          </span>
        ) : null}
      </div>
      <button type="button" onClick={onOpen} className="mt-3 block w-full text-left">
        <span className="line-clamp-2 font-bold">{event.name}</span>
        <span className="mt-1 block text-sm font-medium text-[#e5e5e5]">
          {event.date === isoOf(new Date()) ? "Tonight" : fmtDate(event.date)}
          {event.endDate ? ` – ${fmtDate(event.endDate)}` : ""}
          {time ? ` · ${time}` : ""}
        </span>
        <span className="line-clamp-2 block text-sm text-[#b3b3b3]">
          {placeLabel(event)}
          {distanceBadge(event.distanceMiles, anchorLabel)
            ? ` · ${distanceBadge(event.distanceMiles, anchorLabel)}`
            : ""}
        </span>
        {venueMatch && (
          <span className="mt-1 mr-1 inline-block rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-bold text-[#e5e5e5]">
            Venue match
          </span>
        )}
        {genre && !event.isFestival && (
          <span className="mt-1 inline-block rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-bold text-[#e5e5e5]">
            {genre}
          </span>
        )}
        {event.ageRestriction && (
          <span className="mt-1 ml-1 inline-block rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-bold text-[#e5e5e5]">
            {event.ageRestriction}
          </span>
        )}
        {event.isFestival && (event.lineupCount ?? lineupCount) >= 2 ? (
          <span className="mt-0.5 block truncate text-xs text-[#b3b3b3]">
            {event.lineupCount ?? lineupCount} acts listed
            {(event.artists ?? []).length > 0
              ? ` · ${(event.artists ?? []).slice(0, 2).join(", ")}…`
              : ""}
          </span>
        ) : lineupCount >= 2 ? (
          <span className="mt-0.5 block truncate text-xs text-[#b3b3b3]">
            with {(event.artists ?? []).slice(1, 4).join(", ")}
            {lineupCount > 4 ? ` +${lineupCount - 4} more` : ""}
          </span>
        ) : null}
        <span className="mt-1.5 block text-sm">
          {priceLabel(event) ? (
            <span className="font-bold text-white">{priceLabel(event)}</span>
          ) : (
            <span className="text-[#8a8a8a]">Price not listed</span>
          )}
        </span>
      </button>
    </article>
  );
}

function TrackRow({
  track,
  position,
  isCurrent,
  isPlaying,
  onPlay,
}: {
  track: Track;
  position: number;
  isCurrent: boolean;
  isPlaying: boolean;
  onPlay: () => void;
}) {
  const [broken, setBroken] = useState(false);
  return (
    <li>
      <div
        className={`group flex items-center gap-3 rounded-md px-2 py-2 transition hover:bg-white/10 ${isCurrent ? "bg-white/10" : ""}`}
      >
        <button
          type="button"
          onClick={onPlay}
          aria-label={
            isCurrent && isPlaying
              ? `Pause ${track.title} by ${track.artist}`
              : `Play ${track.title} by ${track.artist} (${sourceLabel(track)})`
          }
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <span className="w-6 shrink-0 text-center text-sm text-[#b3b3b3]">
            {isCurrent && isPlaying ? (
              <span className="flex h-4 items-end justify-center gap-[2px]" aria-hidden>
                {[0, 1, 2].map((b) => (
                  <span
                    key={b}
                    className="cs-eq-bar w-[3px] rounded bg-[#1db954]"
                    style={{ height: 14, animationDelay: `${b * 0.18}s` }}
                  />
                ))}
              </span>
            ) : isCurrent ? (
              <Pause size={15} className="mx-auto text-[#1ed760]" fill="currentColor" />
            ) : (
              position
            )}
          </span>
          {track.artwork && !broken ? (
            <img
              src={track.artwork}
              srcSet={imageSrcSet(track.artwork, [44, 88, 132]) ?? undefined}
              sizes="44px"
              width={44}
              height={44}
              alt=""
              loading="lazy"
              decoding="async"
              className="h-11 w-11 shrink-0 rounded object-cover"
              onError={() => setBroken(true)}
            />
          ) : (
            <span aria-hidden className="block h-11 w-11 shrink-0 overflow-hidden rounded">
              <PosterFallback name={track.artist} small />
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className={`block truncate font-medium ${isCurrent ? "text-[#1ed760]" : ""}`}>
              {track.title}
            </span>
            <span className="block truncate text-sm text-[#b3b3b3]">
              {track.artist}
              {track.album ? ` · ${track.album}` : ""} · {sourceLabel(track)}
            </span>
          </span>
          <span className="shrink-0 text-sm text-[#b3b3b3]">
            {track.kind === "preview" ? "0:30" : fmtDuration(track.durationSec)}
          </span>
        </button>
      </div>
    </li>
  );
}

function ArtistSection({
  artist,
  billingIndex,
  prefetched,
  imageMap,
  event,
  nowPlaying,
  onPlayTracks,
  onTogglePlayPause,
  sectionRef,
  providers,
  onProvidersSeen,
  lineupPending,
  onTimeoutRecovered,
}: {
  artist: string;
  billingIndex: number;
  prefetched?: LineupResult;
  imageMap: Record<string, string>;
  event: ConcertEvent;
  nowPlaying: NowPlaying | null;
  onPlayTracks: (event: ConcertEvent, tracks: Track[], index: number, label: string) => void;
  onTogglePlayPause: () => void;
  sectionRef?: (el: HTMLElement | null) => void;
  providers?: ProviderFlags | null;
  onProvidersSeen?: (providers: unknown) => void;
  // True only while this artist is in the sampled mix and the lineup
  // call is still in flight: wait for its verdict instead of firing a
  // duplicate standalone fetch alongside the lineup pool.
  lineupPending?: boolean;
  onTimeoutRecovered?: (
    artist: string,
    data: ApiResponse<typeof api, "getArtistAudio">,
  ) => void;
}) {
  const [expanded, setExpanded] = useState(billingIndex < 3);
  const needsFetch = !prefetched || isUnknownResult(prefetched);
  const query = useQuery({
    queryKey: ["audio", artist],
    queryFn: () => api.getArtistAudio({ artist }),
    enabled: expanded && needsFetch && !lineupPending,
    // Empty-with-unavailable-legs is unknown, not checked-empty:
    // don't cache it as settled (collapse/re-expand must retry).
    staleTime: (q) => {
      const d = q.state.data;
      return d && d.tracks.length === 0 && (d.sourcesUnavailable?.length ?? 0) > 0
        ? 0
        : 5 * 60_000;
    },
  });
  const recoveredRef = useRef<string | null>(null);
  useEffect(() => {
    if (!prefetched || !isUnknownResult(prefetched) || !query.data) return;
    const key = `${artist}:${query.dataUpdatedAt}`;
    if (recoveredRef.current === key) return;
    recoveredRef.current = key;
    onTimeoutRecovered?.(artist, query.data);
  }, [artist, onTimeoutRecovered, prefetched?.status, query.data, query.dataUpdatedAt]);
  const items: AudioItem[] =
    prefetched && !isUnknownResult(prefetched) ? prefetched.tracks : (query.data?.tracks ?? []);
  const sectionProviders =
    prefetched?.providers ?? query.data?.providers ?? providers ?? null;
  useEffect(() => {
    if (sectionProviders) onProvidersSeen?.(sectionProviders);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sectionProviders]);
  // Genre is provider-derived metadata: only under a known-on provider.
  const genre = sectionProviders?.itunes
    ? (prefetched?.genre ?? query.data?.info?.genre ?? null)
    : null;
  const tracks: Track[] = orderFullFirst(
    playableTracks(
      items.map((t) => toTrack(t, artist, billingIndex)),
      sectionProviders,
    ),
  );
  const emptyInfo = {
    providers: sectionProviders,
    sourcesChecked: prefetched?.sourcesChecked ?? query.data?.sourcesChecked,
    sourcesUnavailable: prefetched?.sourcesUnavailable ?? query.data?.sourcesUnavailable,
  };
  const label = `${artist} sampler`;
  const isThisQueue = nowPlaying?.event.id === event.id && nowPlaying.label === label;

  return (
    <section ref={sectionRef} className="scroll-mt-6 border-t border-[#2a2a2a] py-3">
      <div className="flex items-center gap-3">
        <ArtistAvatar artist={artist} imageMap={imageMap} />
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <span className="truncate font-bold">{artist}</span>
          {genre && (
            <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-bold text-[#e5e5e5]">
              {genre}
            </span>
          )}
          {!expanded && prefetched && isUnknownResult(prefetched) && (
            <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-bold text-[#b3b3b3]">
              didn't load — tap to retry
            </span>
          )}
          <ChevronDown
            size={17}
            className={`shrink-0 text-[#b3b3b3] transition ${expanded ? "rotate-180" : ""}`}
          />
        </button>
        {tracks.length > 0 && (
          <button
            type="button"
            onClick={() =>
              isThisQueue ? onTogglePlayPause() : onPlayTracks(event, tracks, 0, label)
            }
            aria-label={
              isThisQueue && nowPlaying.playing ? `Pause ${artist} sampler` : `Play ${artist} sampler`
            }
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#1db954] text-black transition hover:scale-105 hover:bg-[#1ed760]"
          >
            {isThisQueue && nowPlaying.playing ? (
              <Pause size={17} fill="currentColor" />
            ) : (
              <Play size={17} fill="currentColor" />
            )}
          </button>
        )}
      </div>
      {expanded && (
        <div className="mt-2">
          {needsFetch && query.isPending && providerCopy(sectionProviders).capability !== "off" ? (
            <p role="status" className="flex items-center gap-2 px-2 py-2 text-sm text-[#b3b3b3]">
              <Disc3 size={16} className="animate-spin text-[#1db954]" /> Finding {artist}'s
              music…
            </p>
          ) : tracks.length === 0 ? (
            <div className="px-2 py-2 text-sm text-[#b3b3b3]">
              <p>{providerCopy(sectionProviders).emptyFor(artist, emptyInfo)}</p>
              {((prefetched && isUnknownResult(prefetched)) ||
                (query.data?.sourcesUnavailable?.length ?? 0) > 0) && (
                <button
                  type="button"
                  onClick={() => void query.refetch()}
                  disabled={query.isFetching}
                  className="mt-2 rounded-full bg-white px-4 py-1.5 text-sm font-bold text-black transition hover:scale-[1.03] disabled:opacity-50"
                >
                  {query.isFetching ? "Retrying…" : "Try again"}
                </button>
              )}
            </div>
          ) : (
            <ol>
              {tracks.map((t, i) => (
                <TrackRow
                  key={t.key}
                  track={t}
                  position={i + 1}
                  isCurrent={
                    isThisQueue && nowPlaying.tracks[nowPlaying.index]?.key === t.key
                  }
                  isPlaying={Boolean(isThisQueue && nowPlaying.playing)}
                  onPlay={() =>
                    isThisQueue && nowPlaying.tracks[nowPlaying.index]?.key === t.key
                      ? onTogglePlayPause()
                      : onPlayTracks(event, tracks, i, label)
                  }
                />
              ))}
            </ol>
          )}
          <div className="px-2 pt-2"><ListenMore artist={artist} compact /></div>
        </div>
      )}
    </section>
  );
}

interface DoorDisplay {
  count: number;
  mostRecent: string;
  rangeLabel: string;
  patterns: { category: string; label: string; count: number; dates: string[] }[];
  singles: { date: string; category: string; label: string; text: string }[];
}

const DOOR_CATEGORY_OPTIONS: [string, string][] = [
  ["bags", "Bags"],
  ["water", "Water bottles"],
  ["id", "ID / age check"],
  ["metal", "Metal check / wanding"],
  ["food", "Outside food or drinks"],
  ["cameras", "Cameras / recording"],
  ["policy", "The door policy itself"],
  ["other", "Something else"],
];

// Attendee door reports (venue info stage 3): approved reports render
// as evidence (count + dates), never as a verdict about the venue; a
// "Was the door different?" form files a new report into the admin
// review queue — nothing appears here until it is approved there.
// No account and no submitter identity, by design.
function DoorReportSection({
  venue,
  statedPolicy,
  contribution = false,
}: {
  venue: string;
  statedPolicy: string;
  // Tier 3 (2026-12-29): when no stated policy could be found
  // anywhere, the form flips from "what was different" to a
  // contribution — the attendee states the venue's door rule as
  // they know it. Same queue, same review, same corroboration
  // display; a contribution never becomes stated policy.
  contribution?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState(contribution ? "policy" : "bags");
  const [happened, setHappened] = useState("");
  const [showDate, setShowDate] = useState("");
  const [stated, setStated] = useState(statedPolicy);
  const [website, setWebsite] = useState(""); // honeypot; humans never see it
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const reportsQuery = useQuery({
    queryKey: ["door-reports", venue],
    queryFn: async (): Promise<DoorDisplay | null> => {
      const res = await fetch(
        `/api/saved?updates=door-reports&venue=${encodeURIComponent(venue)}`);
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      return (data?.display as DoorDisplay) ?? null;
    },
    staleTime: 5 * 60_000,
  });
  const display = reportsQuery.data;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/saved?updates=door-report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          venue, category, happened: happened.trim(),
          showDate, stated: contribution ? null : stated.trim() || null,
          website,
          ...(contribution ? { kind: "contribution" } : {}),
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(
          res.status === 429
            ? "Too many reports just now — wait a bit and try again."
            : res.status === 503
              ? "Reports aren't available right now — try again later."
              : data?.error?.message ??
                "That didn't save on our end — try again in a moment.");
        return;
      }
      setDone(true);
    } catch {
      setError("That didn't save on our end — try again in a moment.");
    } finally {
      setBusy(false);
    }
  };
  const inputCls =
    "min-h-11 w-full rounded-xl bg-white/10 px-3 py-2 text-sm text-white placeholder:text-[#8a8a8a] outline-none ring-[#1db954] focus:ring-2";
  return (
    <div className="mt-2">
      {display && (
        <div className="mt-1">
          <p className="text-xs font-bold tracking-wide text-white uppercase">
            Attendee door reports
          </p>
          <p className="mt-0.5 text-xs text-[#b3b3b3]">
            {display.count} report{display.count === 1 ? "" : "s"} ·{" "}
            {display.rangeLabel} · most recent {fmtDate(display.mostRecent)}
          </p>
          {display.patterns.map((p) => (
            <p key={p.category} className="mt-1 text-sm text-[#b3b3b3]">
              Reported at multiple shows — {p.label}: {p.count} reports (
              {p.dates.map((d) => fmtDate(d)).join(", ")})
            </p>
          ))}
          {display.singles.map((s, i) => (
            <p key={`${s.date}-${i}`} className="mt-1 text-sm text-[#b3b3b3]">
              One attendee's report — {fmtDate(s.date)} ({s.label}):{" "}
              {s.text}
            </p>
          ))}
        </div>
      )}
      {done ? (
        <p className="mt-2 text-sm text-[#b3b3b3]">
          Thanks — reports are reviewed before they appear here.
        </p>
      ) : open ? (
        <div className="mt-2 space-y-2">
          <label className="block">
            <span className="mb-1 block text-xs font-bold">
              {contribution ? "What is the rule about?" : "What was different?"}
            </span>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className={inputCls}
            >
              {DOOR_CATEGORY_OPTIONS.map(([value, label]) => (
                <option key={value} value={value} className="bg-[#282828]">
                  {label}
                </option>
              ))}
            </select>
          </label>
          {!contribution && (
            <label className="block">
              <span className="mb-1 block text-xs font-bold">
                What did the venue's policy say?
              </span>
              <input
                value={stated}
                onChange={(e) => setStated(e.target.value)}
                placeholder="Not stated"
                maxLength={300}
                className={inputCls}
              />
            </label>
          )}
          <label className="block">
            <span className="mb-1 block text-xs font-bold">
              {contribution
                ? "What is the venue's door rule?"
                : "What actually happened at the door?"}
            </span>
            <textarea
              value={happened}
              onChange={(e) => setHappened(e.target.value)}
              rows={3}
              maxLength={500}
              placeholder={contribution
                ? "e.g. All bags are searched at the door and no outside drinks are allowed"
                : "e.g. My sealed water bottle was confiscated at the door"}
              className={inputCls}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-bold">
              {contribution ? "When did you last go?" : "Show date"}
            </span>
            <input
              type="date"
              required
              value={showDate}
              onChange={(e) => setShowDate(e.target.value)}
              className={inputCls}
            />
          </label>
          <input
            type="text"
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
            autoComplete="off"
            tabIndex={-1}
            aria-hidden="true"
            className="hidden"
          />
          {error && (
            <p role="alert" className="text-sm text-[#f15e6c]">{error}</p>
          )}
          <button
            type="button"
            disabled={busy || happened.trim().length < 20 || !showDate}
            onClick={submit}
            className="min-h-11 rounded-full bg-[#1db954] px-4 py-2 text-sm font-extrabold text-black transition hover:bg-[#1ed760] disabled:opacity-50"
          >
            {busy ? "Sending…" : "Send report for review"}
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="tap mt-1 text-sm font-bold text-white underline underline-offset-4"
        >
          {contribution
            ? "Know this venue's door rules? Contribute them"
            : "Was the door different?"}
        </button>
      )}
    </div>
  );
}

// Per-field provenance for resolved venue info (from the
// venue-info API): venue-site quotes came from the venue's own
// pages, web-search quotes were found through a web search
// and are labeled as such — never presented as the venue's site.
type VenueInfoSource = {
  sourceType: "venue-site" | "web-search" | "registry";
  sourceUrl: string | null;
  viaSnippet?: boolean;
  reviewed?: boolean;
};

const sourceHost = (url: string | null): string | null => {
  if (!url) return null;
  try { return new URL(url).hostname.replace(/^www\./, ""); }
  catch { return null; }
};

function webSearchLabel(source?: VenueInfoSource | null): string | null {
  if (!source || source.sourceType !== "web-search") return null;
  const host = sourceHost(source.sourceUrl);
  return `Found via web search${host ? ` — ${host}` : ""}` +
    `${source.viaSnippet ? " (from a search result snippet)" : ""}.`;
}

// Venue info block (registry info + crawler statements: age /
// door / access). Rendered in the Venue & links section, directly
// under the maps/directions info (Kim, 2026-12-29) — the venue
// context, not the top of the page. Renders only when the venue
// has info; the caller gates on venueInfo.
function VenueInfoBlock({
  info,
  sources,
  venue,
  showDoorNote,
  showDoorNoteSource,
}: {
  info: NonNullable<ReturnType<typeof venueInfoFor>>;
  sources?: Partial<Record<"doorPolicy" | "agePolicy" | "adaAccess", VenueInfoSource>> | null;
  venue: string | null | undefined;
  showDoorNote?: string | null;
  showDoorNoteSource?: string | null;
}) {
  const ageWeb = webSearchLabel(sources?.agePolicy);
  const doorWeb = webSearchLabel(sources?.doorPolicy);
  const adaWeb = webSearchLabel(sources?.adaAccess);
  return (
    <div className="mt-4 rounded-xl bg-[#181818] p-4">
      <h2 className="text-base font-bold">Good to know</h2>
      <div className="mt-1.5 space-y-1 text-sm text-[#b3b3b3]">
        {info.agePolicy && (
          <p>
            <span className="font-bold text-white">Age policy:</span>{" "}
            {info.agePolicy}
            {ageWeb ? "" : " — as stated by the venue"}
            {ageWeb && <span className="block text-xs">{ageWeb}</span>}
          </p>
        )}
        {info.doorPolicy && (
          <p>
            <span className="font-bold text-white">At the door:</span>{" "}
            {info.doorPolicy}
            {doorWeb && <span className="block text-xs">{doorWeb}</span>}
          </p>
        )}
        {info.adaAccess && (
          <p>
            <span className="font-bold text-white">Accessibility:</span>{" "}
            {info.adaAccess}
            {adaWeb && <span className="block text-xs">{adaWeb}</span>}
          </p>
        )}
        {info.doorPolicy && (
          <p className="text-xs">
            That is the venue's stated policy — door enforcement can
            vary night to night.
          </p>
        )}
        {showDoorNote && showDoorNote !== info.doorPolicy && (
          <p>
            <span className="font-bold text-white">For this show:</span>{" "}
            {showDoorNote}
            {showDoorNoteSource
              ? ` — as listed by ${showDoorNoteSource}`
              : ""}
          </p>
        )}
        {info.doorPolicy && venue && (
          <DoorReportSection
            venue={venue}
            statedPolicy={info.doorPolicy}
          />
        )}
      </div>
    </div>
  );
}

// Tier 3 (2026-12-29): both the venue's own site and a web search
// came up empty. Instead of showing nothing, the block says what
// was looked through and what was looked for — from the persisted
// search record, so later loads render the same note without
// re-searching — and invites a contribution through the
// door-report flow.
type VenueSearchRecord = {
  venue?: string | null;
  at: string;
  siteAttempted: boolean;
  webSearched: boolean;
  webSearchBlocked?: boolean;
  webSearchUnavailable?: boolean;
  missing: string[];
};

function VenueSearchNoteBlock({
  venue,
  search,
}: {
  venue: string | null | undefined;
  search: VenueSearchRecord;
}) {
  const name = search.venue ?? venue ?? "this venue";
  const looked = [
    search.siteAttempted ? `checked ${name}'s official site` : null,
    search.webSearched
      ? search.webSearchBlocked
        ? "tried a web search, but the search was blocked"
        : "searched the web"
      : search.webSearchUnavailable
        ? "could not run a web search"
        : null,
  ].filter(Boolean).join(" and ");
  return (
    <div className="mt-4 rounded-xl bg-[#181818] p-4">
      <h2 className="text-base font-bold">Good to know</h2>
      <p className="mt-1.5 text-sm text-[#b3b3b3]">
        We {looked || "looked"}
        {search.missing.length
          ? ` for its ${search.missing.join(", ")}`
          : ""}
        {" "}on {fmtTimestampDate(search.at)} and couldn't find a
        stated policy.
      </p>
      {venue && (
        <DoorReportSection venue={venue} statedPolicy="" contribution />
      )}
    </div>
  );
}

function EventDetail({
  event,
  poolEvents,
  imageMap,
  saved,
  onBack,
  onToggleSaved,
  onPlayTracks,
  nowPlaying,
  onTogglePlayPause,
  providers,
  onProvidersSeen,
  anchorLabel,
  onVerified,
  onSharePlaylist,
  onEmbedPlayer,
  autoPlayPlaylist,
}: {
  event: ConcertEvent;
  poolEvents?: ConcertEvent[];
  anchorLabel?: string;
  imageMap: Record<string, string>;
  saved: boolean;
  onBack: () => void;
  onVerified?: (id: string, patch: VerifiedPatch) => void;
  onToggleSaved: () => void;
  onPlayTracks: (event: ConcertEvent, tracks: Track[], index: number, label: string) => void;
  nowPlaying: NowPlaying | null;
  onTogglePlayPause: () => void;
  providers?: ProviderFlags | null;
  onProvidersSeen?: (providers: unknown) => void;
  onSharePlaylist?: () => void;
  onEmbedPlayer?: () => void;
  autoPlayPlaylist?: boolean;
}) {
  const [lineupOverride, setLineupOverride] = useState<{
    artists: string[];
    lineupStatus: ConcertEvent["lineupStatus"];
    lineupSources: ConcertEvent["lineupSources"];
    lineupCount: number | null;
  } | null>(null);
  const [billRequested, setBillRequested] = useState(false);
  const [shuffleOn, setShuffleOn] = useState(false);
  const [shuffleSeed, setShuffleSeed] = useState(1);
  const sectionRefs = useRef(new Map<string, HTMLElement>());
  const queryClient = useQueryClient();

  useEffect(() => {
    setLineupOverride(null);
    setBillRequested(false);
    setShuffleOn(false);
  }, [event.id]);

  const artists =
    lineupOverride?.artists ??
    (event.artists && event.artists.length > 0 ? event.artists : [event.artist]);
  const lineupStatus = lineupOverride?.lineupStatus ?? event.lineupStatus;
  const lineupSources = lineupOverride?.lineupSources ?? event.lineupSources ?? [];
  const multiArtist = artists.length >= 2;

  // Festivals with only a headliner in the metro listing: check the
  // event's own page for the structured bill. Concerts wait for the tap.
  // Dice included: /api/lineup supports dice.fm page-props bills
  // (zz-api-lineup-spec-1715 §10.1); Eventbrite/StubHub stay
  // unsupported server-side, so never ask for them.
  const canFetchBill = ["Songkick", "JamBase", "Ticketmaster", "Dice"].includes(event.source);

  // Live sold-out/price verification (2026-12-15): listings are
  // cached, so opening detail re-checks the source page live
  // (server caches the result 30m per event). Runs alongside —
  // never blocks tickets/playback; result updates in place and
  // reflects back to the card via onVerified.
  const verifySource = event.ticketSource ?? event.source;
  const verifyQuery = useQuery({
    queryKey: ["verify", event.id, event.url, verifySource],
    queryFn: () =>
      api.verifyEvent({
        url: event.url,
        source: verifySource,
        artist: event.artist,
        date: event.date,
        city: event.city,
        state: event.state,
        venue: event.venue,
      }),
    staleTime: 30 * 60_000,
    retry: 0,
  });
  const verify = verifyQuery.data ?? null;
  useEffect(() => {
    if (!verify || verify.status === "unknown") return;
    onVerified?.(event.id, {
      soldOut: verify.status === "sold_out",
      soldOutSource: verify.status === "sold_out" ? verifySource : null,
      price: verify.price,
      priceSource: verify.priceSource,
      priceUrl: verify.priceUrl,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verify?.status, verify?.price, verify?.checkedAt, event.id]);
  const billQuery = useQuery({
    queryKey: ["lineup", event.url],
    queryFn: () =>
      api.getLineup({
        url: event.url,
        source: event.source,
        name: event.name,
        venue: event.venue,
        isFestival: event.isFestival,
      }),
    enabled: canFetchBill && !multiArtist && (event.isFestival || billRequested),
    staleTime: 60 * 60_000,
  });
  useEffect(() => {
    if (billQuery.data && billQuery.data.artists.length >= 2) {
      setLineupOverride({
        artists: billQuery.data.artists,
        lineupStatus: billQuery.data.lineupStatus,
        lineupSources: billQuery.data.lineupSources,
        lineupCount: billQuery.data.lineupCount,
      });
    }
  }, [billQuery.data]);

  const mixArtists = sampleMixArtists(artists);
  // Override count is the pre-cap total (null = source signalled more
  // acts without counting them, e.g. Dice free-text overflow: fall
  // back to the named artists, partial copy covers the understatement).
  const totalActs = lineupOverride
    ? lineupOverride.lineupCount ?? artists.length
    : event.lineupCount ?? artists.length;
  // Honest bill-check state (§8.5): down/timeout/unsupported mean the
  // full lineup was NOT checked — never present that as headliner-only.
  // Only status "empty" proves no support acts are listed. The coarse
  // reason code is never rendered raw.
  const billUnchecked =
    billQuery.data?.status === "down" ||
    billQuery.data?.status === "timeout" ||
    billQuery.data?.status === "unsupported";
  const lineupQuery = useQuery({
    queryKey: ["lineup-audio", event.id, mixArtists.join("|")],
    queryFn: () => api.getLineupAudio({ artists: mixArtists }),
    enabled: multiArtist,
    // A timeout/unavailable entry is unknown, not settled: never serve
    // it as fresh cache. Settled results keep the 5-minute stale time.
    staleTime: (query) =>
      query.state.data?.results.some(isUnknownResult) ? 0 : 5 * 60_000,
  });

  // Headliner audio + iTunes artist info (genre, albums, links).
  const audioQuery = useQuery({
    queryKey: ["audio", event.artist],
    queryFn: () => api.getArtistAudio({ artist: event.artist }),
    enabled: !event.isFestival,
    staleTime: 5 * 60_000,
  });
  const info: ArtistInfo | null = audioQuery.data?.info ?? null;

  const vlogsQuery = useQuery({
    queryKey: ["vlogs", event.name, event.city, event.editionYear, event.state],
    queryFn: () =>
      api.getVlogs({
        festival: event.name,
        city: event.city,
        editionYear: event.editionYear ?? Number(event.date.slice(0, 4)),
        state: event.state,
      }),
    enabled: event.isFestival && event.vlogEligible !== false,
    staleTime: 60 * 60_000,
  });

  // Dynamic photos for lineup artists (chips/avatars), checked server-side.
  const [lineupImages, setLineupImages] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!multiArtist) return;
    const wanted = artists.slice(0, 36).filter((a) => !imageMap[a]);
    if (wanted.length === 0) return;
    let cancelled = false;
    api
      .getArtistImages({ artists: wanted })
      .then((res) => {
        if (cancelled) return;
        setLineupImages((prev) => {
          const next = { ...prev };
          for (const img of res.images) next[img.artist] = img.image;
          return next;
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event.id, multiArtist, artists.join("|"), providers?.itunes]);
  const allImages = { ...imageMap, ...lineupImages };

  const results = lineupQuery.data?.results ?? [];
  const detailProviders =
    audioQuery.data?.providers ??
    results.find((r) => r.providers)?.providers ??
    providers ??
    null;
  const copy = providerCopy(detailProviders);
  useEffect(() => {
    if (detailProviders) onProvidersSeen?.(detailProviders);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailProviders]);
  // Kill clearing (detail): lineup photos may include artwork-leg
  // entries mixed with Wikipedia ones. On a transition to known-off
  // for that provider (incl. first sighting), drop them; the image
  // effect above re-runs on the providers dep and refetches the
  // still-allowed Wikipedia leg. Transition-only, so a same-value
  // capability object cannot wipe refetched photos.
  const detailItunesRef = useRef<boolean | null>(null);
  useEffect(() => {
    const itunes = detailProviders ? detailProviders.itunes : null;
    const prev = detailItunesRef.current;
    detailItunesRef.current = itunes;
    if (itunes === false && prev !== false) {
      setLineupImages((prevImages) =>
        Object.keys(prevImages).length ? {} : prevImages,
      );
    }
  }, [detailProviders]);
  const mix = useMemo(() => buildLineupMix(results), [results]);
  const displayMix = useMemo(
    () => (shuffleOn ? shuffled(mix, shuffleSeed) : mix),
    [mix, shuffleOn, shuffleSeed],
  );
  // A kill (or pending load) that empties the mix also un-shuffles it:
  // Shuffle is disabled empty, so a stuck shuffleOn would be unfixable.
  useEffect(() => {
    if (mix.length === 0 && shuffleOn) setShuffleOn(false);
  }, [mix.length, shuffleOn]);
  const mixLabel = "Lineup Mix";
  const isMixQueue = nowPlaying?.event.id === event.id && nowPlaying.label === mixLabel;
  const missingArtists = results
    .filter(
      (r) =>
        !isUnknownResult(r) &&
        playableTracks(
          r.tracks.map((t) => toTrack(t, r.artist, 0)),
          r.providers,
        ).length === 0,
    )
    .map((r) => r.artist);
  const inMixCount = new Set(mix.map((t) => t.artist)).size;
  const unknownArtists = results
    .filter(isUnknownResult)
    .map((r) => r.artist);
  const anyTimeout = results.some((r) => r.status === "timeout");
  // A section that recovers an unknown artist merges its result into
  // the lineup cache so the mix/count heal in place — no lineup
  // refetch (that would refire the whole 15s fan-out per recovery).
  const healTimeoutArtist = (
    artist: string,
    data: ApiResponse<typeof api, "getArtistAudio">,
  ) => {
    if (data.tracks.length === 0 && (data.sourcesUnavailable?.length ?? 0) > 0) return;
    queryClient.setQueryData<ApiResponse<typeof api, "getLineupAudio">>(
      ["lineup-audio", event.id, mixArtists.join("|")],
      (old) =>
        !old || !old.results.some((r) => r.artist === artist && isUnknownResult(r))
          ? old
          : {
              results: old.results.map((r) =>
                r.artist === artist
                  ? {
                      ...r,
                      tracks: data.tracks,
                      status: data.tracks.length > 0 ? ("ok" as const) : ("empty" as const),
                      genre: data.info?.genre ?? null,
                      artwork: data.info?.artwork ?? null,
                      providers: data.providers ?? null,
                      flagsFingerprint: data.flagsFingerprint ?? null,
                      sourcesChecked: data.sourcesChecked ?? [],
                      sourcesUnavailable: data.sourcesUnavailable ?? [],
                    }
                  : r,
              ),
            },
    );
  };
  const anySectionTracks = results.some(
    (r) =>
      playableTracks(
        r.tracks.map((t) => toTrack(t, r.artist, 0)),
        r.providers,
      ).length > 0,
  );

  const singleTracks: Track[] = orderFullFirst(
    playableTracks(
      (audioQuery.data?.tracks ?? []).map((t) => toTrack(t, event.artist, 0)),
      detailProviders,
    ),
  );
  const lineupEmptyInfo = {
    providers: detailProviders,
    sourcesChecked: results.flatMap((r) => r.sourcesChecked ?? []),
    sourcesUnavailable: results.flatMap((r) => r.sourcesUnavailable ?? []),
  };
  const singleEmptyInfo = {
    providers: detailProviders,
    sourcesChecked: audioQuery.data?.sourcesChecked,
    sourcesUnavailable: audioQuery.data?.sourcesUnavailable,
  };
  // Provider-derived artist info (genre/albums/links) renders only
  // when its provider is known on — cached info must not outlive a kill.
  const visibleInfo = detailProviders?.itunes ? info : null;
  // Verified venue info (registry, from the venue's own website only);
  // null for venues without verified info — the block simply doesn't render.
  const staticVenueInfo = venueInfoFor(event.venue);
  // Venue info read (2026-12-29): the registry's curated info is
  // the instant fallback; this fetch asks the server for the
  // RESOLVED info (registry merged under click-crawled live
  // statements merged under the approved overlay) plus per-field
  // provenance and, when nothing could be found anywhere, the
  // persisted search record for the transparency note. CLICK
  // CRAWL: for a venue with no info and a due crawl state, the
  // server crawls that venue at this moment (own site, then web
  // search) — the view never blocks on it; react-query swaps the
  // data in when the read returns. The event's venueUrl seed is
  // passed as the official-site hint for non-registry venues (the
  // server re-validates it), and the city for the web search.
  // SETTLING (2026-12-29 fix): a crawl triggered by another
  // visitor's click (or one still running when this read was
  // answered) comes back settled:false — the view keeps polling
  // every 3s, bounded, until the crawl's outcome (info, or the
  // search-record note) lands in THIS open view. A failed read
  // (null data) polls on the same bound; a settled answer, with
  // or without info, stops the polling for good.
  // Listing-pool site seed (fix #3, Route A): the clicked event's
  // own venueUrl if it has one, else the best venueUrl any loaded
  // event at the same venue carries — venueUrl is populated
  // opportunistically by the listing lanes, so the venue's whole
  // pool is a far stronger seed than the single clicked listing.
  // The server re-validates the seed and re-checks the venue's
  // identity on the fetched page; the seed only tells the crawl
  // where to look.
  const poolSiteSeed = useMemo(
    () => poolVenueSiteSeed(poolEvents ?? [], event),
    [poolEvents, event]);
  const siteSeed = poolSiteSeed ?? event.venueUrl ?? null;
  const liveVenueInfoQuery = useQuery({
    queryKey: ["venue-info", event.venue, siteSeed, event.city],
    enabled: Boolean(event.venue),
    staleTime: 5 * 60_000,
    refetchInterval: (query) => {
      const d = query.state.data;
      if (d && d.settled !== false) return false;
      const attempts =
        (query.state.dataUpdateCount ?? 0) +
        (query.state.fetchFailureCount ?? 0);
      return attempts >= 10 ? false : 3000;
    },
    queryFn: async () => {
      const params = new URLSearchParams({
        updates: "venue-info", venue: event.venue!,
      });
      if (siteSeed) params.set("site", siteSeed);
      if (event.city) params.set("city", event.city);
      const res = await fetch(`/api/saved?${params.toString()}`);
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      if (!data) return null;
      return {
        info: (data.info ?? null) as ReturnType<typeof venueInfoFor>,
        sources: (data.sources ?? null) as
          Partial<Record<"doorPolicy" | "agePolicy" | "adaAccess",
            VenueInfoSource>> | null,
        search: (data.search ?? null) as VenueSearchRecord | null,
        settled: (data.settled ?? null) as boolean | null,
      };
    },
  });
  const venueInfo = liveVenueInfoQuery.data?.info ?? staticVenueInfo;
  const venueInfoSources = liveVenueInfoQuery.data?.sources ?? null;
  const venueSearch = liveVenueInfoQuery.data?.search ?? null;
  // This venue's page on the site (/venue/...), minted fail-closed
  // with the share-link rules; null when no page is known to exist,
  // in which case the header shows the venue name as plain text.
  const venuePage = venuePagePath(event, undefined, isPlaceholderVenue);
  const venueLocality = placeLocality(event);
  const singleLabel = `${event.artist} sampler`;
  const isSingleQueue = nowPlaying?.event.id === event.id && nowPlaying.label === singleLabel;

  // Shared playlist link autoplay: start the mix/sampler once its
  // tracks resolve. If the browser blocks autoplay, the existing
  // tap-to-play surface takes over — never a silent stall.
  const autoPlayedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!autoPlayPlaylist || autoPlayedRef.current === event.id) return;
    if (multiArtist && displayMix.length > 0) {
      autoPlayedRef.current = event.id;
      onPlayTracks(event, displayMix, 0, mixLabel);
    } else if (!multiArtist && singleTracks.length > 0) {
      autoPlayedRef.current = event.id;
      onPlayTracks(event, singleTracks, 0, singleLabel);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPlayPlaylist, event.id, multiArtist, displayMix.length, singleTracks.length]);

  const time = fmtTime(event.time);
  const sourcesText = lineupSources.length > 0 ? lineupSources.join(" + ") : event.source;
  // Ticket-link owner can differ from listing source after a merged
  // festival URL swap; every ticket claim names ticketSource, and a
  // StubHub ticket link is always labelled resale (space parity).
  const ticketSource = event.ticketSource ?? event.source;
  const ticketVia = ticketSource !== event.source
    ? ticketSource === "StubHub"
      ? " · resale tickets on StubHub"
      : ` · tickets on ${ticketSource}`
    : "";
  // Facebook Marketplace: outbound peer-to-peer resale *search* only
  // (encore-marketplace.js) — no listings/prices seen or claimed,
  // null when name/venue city is missing or placeholder.
  const marketplace = marketplaceTicketSearch(event);

  return (
    <section className="cs-fade-in">
      <div
        className="px-4 pt-3 pb-3 sm:px-6 sm:pt-4 sm:pb-6"
        style={{
          background: `linear-gradient(180deg, ${gradientFor(event.artist).match(/#[0-9a-f]{6}/i)?.[0] ?? "#535353"}66, transparent)`,
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-black/60 transition hover:bg-black/80"
            aria-label="Back to shows"
          >
            <ChevronLeft size={22} />
          </button>
          <button
            type="button"
            onClick={onToggleSaved}
            aria-pressed={saved}
            className="flex min-h-11 shrink-0 touch-manipulation items-center gap-2 rounded-full bg-black/60 px-4 py-2 text-sm font-bold whitespace-nowrap transition hover:bg-black/80"
          >
            <Heart
              size={18}
              className={saved ? "text-[#1db954]" : ""}
              fill={saved ? "currentColor" : "none"}
            />
            {saved ? "Saved" : "Save"}
          </button>
        </div>
        {/* P0-2 (zz-design-verify-2110): sampler rows in the first fold.
            Mobile hero is one compact row (96px art beside the title),
            not stacked bands; Albums / maps / genre links / full-bill /
            lineup rail all move below the track rows. Desktop (sm+)
            keeps the large hero. */}
        <div className="mt-3 flex flex-row items-start gap-4 sm:mt-4 sm:items-end sm:gap-5">
          <div className="w-24 shrink-0 sm:w-52">
            <Cover event={event} imageMap={allImages} priority />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-bold tracking-wide uppercase">
              {event.isFestival ? "Festival" : "Concert"}
              {multiArtist ? ` · ${totalActs} acts listed` : ""}
              {event.verifiedVenue ? " · ✓ Verified venue" : ""}
            </p>
            <h1 className="mt-1 text-2xl leading-tight font-extrabold tracking-tight break-words sm:text-5xl">
              {event.name}
            </h1>
            <p className="mt-1 text-sm text-[#e5e5e5] sm:mt-2">
              {fmtDate(event.date)}
              {event.endDate ? ` – ${fmtDate(event.endDate)}` : ""}
              {time ? ` · listed time ${time}` : ""} ·{" "}
              {venuePage ? (
                <a
                  href={venuePage}
                  className="font-bold text-white underline decoration-white/40 underline-offset-4 transition hover:decoration-white"
                >
                  {venueLabel(event)}
                </a>
              ) : (
                venueLabel(event)
              )}
              {venueLocality ? ` · ${venueLocality}` : ""}
              {distanceBadge(event.distanceMiles, anchorLabel)
                ? ` · ${distanceBadge(event.distanceMiles, anchorLabel)}`
                : ""}
            </p>
            <p className="mt-1 text-sm text-[#b3b3b3]">
              {event.soldOut
                ? `${priceLabel(event)}${event.price !== null ? "" : " — check for waitlist or resale"} · listed on ${event.source}${ticketVia}`
                : event.price !== null
                  ? `Tickets ${priceLabel(event) ?? ""} · listed on ${event.source}${ticketVia}`
                  : ticketSource === "StubHub" && event.source === "StubHub"
                    ? "Resale listing on StubHub · price not listed until you open the ticket page"
                    : `Listed on ${event.source}${ticketVia} · price not listed until you open the ticket page`}
            </p>
            {event.ageRestriction && (
              <p className="mt-1 text-sm text-[#b3b3b3]">
                Age restriction: {event.ageRestriction}
                {event.ageRestrictionSource
                  ? ` (as listed by ${event.ageRestrictionSource})`
                  : ""}
              </p>
            )}
            <p role="status" className="mt-1 text-sm font-bold">
              {verifyQuery.isPending ? (
                <span className="text-[#b3b3b3]">Checking availability…</span>
              ) : verify?.cancelled ? (
                <span className="text-[#f15e6c]">Cancelled — verified just now on {verifySource}</span>
              ) : verify?.status === "sold_out" ? (
                <span className="text-[#f15e6c]">
                  Sold out on {verifySource} · checked{" "}
                  {verify.cache === "hit" ? "within the last 30 min" : "just now"}
                  {verify.resaleAvailable && verify.price !== null
                    ? ` · resale from ${fmtPrice(verify.price)} on Vivid Seats`
                    : ""}
                </span>
              ) : verify?.status === "available" ? (
                <span className="text-[#1db954]">
                  ✓ Available on {verifySource} · checked{" "}
                  {verify.cache === "hit" ? "within the last 30 min" : "just now"}
                  {verify.price !== null && verify.priceSource === verifySource
                    ? ` · from ${fmtPrice(verify.price)} before fees`
                    : ""}
                </span>
              ) : (
                <span className="text-[#b3b3b3]">
                  Couldn't verify availability on {verifySource} — check the ticket page
                  {verify?.resaleAvailable && verify.price !== null
                    ? ` · resale from ${fmtPrice(verify.price)} on Vivid Seats`
                    : ""}
                </span>
              )}
            </p>
            {multiArtist && (
              <p className="mt-1 line-clamp-1 text-sm text-[#b3b3b3] sm:line-clamp-none">
                {artists.slice(0, 6).join(" · ")}
                {artists.length > 6 ? ` · +${artists.length - 6} more` : ""}
              </p>
            )}

          </div>
        </div>

        {/* Hero actions stack vertically (Share playlist under Get
            tickets) — a single nowrap row pushed Share half off-screen
            on mobile. No horizontal scroll/overflow here. */}
        <div className="mt-3 flex items-start gap-2.5 sm:mt-6 sm:gap-3">
          <button
            type="button"
            disabled={multiArtist ? mix.length === 0 : singleTracks.length === 0}
            onClick={() => {
              if (multiArtist) {
                if (isMixQueue) onTogglePlayPause();
                else onPlayTracks(event, displayMix, 0, mixLabel);
              } else if (isSingleQueue) onTogglePlayPause();
              else onPlayTracks(event, singleTracks, 0, singleLabel);
            }}
            aria-label={
              multiArtist
                ? isMixQueue && nowPlaying.playing
                  ? "Pause Lineup Mix"
                  : "Play Lineup Mix"
                : isSingleQueue && nowPlaying.playing
                  ? `Pause ${event.artist} sampler`
                  : `Play ${event.artist} sampler`
            }
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#1db954] text-black shadow-xl transition hover:scale-105 hover:bg-[#1ed760] disabled:opacity-40 sm:h-14 sm:w-14"
          >
            {(multiArtist ? isMixQueue : isSingleQueue) && nowPlaying?.playing ? (
              <Pause size={26} fill="currentColor" />
            ) : (
              <Play size={26} fill="currentColor" />
            )}
          </button>
          <div className="flex min-w-0 flex-col items-start gap-2.5">
            <a
              href={outHref(event.url, ticketSource, "detail")}
              target="_blank"
              rel={affiliateHref(event.url, ticketSource, AFFILIATE_CONFIG).paid ? "sponsored noopener noreferrer" : "noreferrer"}
              className="flex max-w-full items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-bold whitespace-nowrap text-black transition hover:scale-[1.03]"
            >
              <Ticket size={18} className="shrink-0" />{" "}
              {ticketSource === "StubHub"
                ? "Resale tickets on StubHub"
                : `Get tickets on ${ticketSource}`}{" "}
              ↗
            </a>
            {affiliateHref(event.url, ticketSource, AFFILIATE_CONFIG).paid && (
              <p className="max-w-md text-xs leading-relaxed text-[#b3b3b3]">{PAID_LINK_DISCLOSURE}</p>
            )}
            {onSharePlaylist && (
              <button
                type="button"
                onClick={onSharePlaylist}
                aria-label={multiArtist ? "Share this lineup playlist" : "Share this sampler playlist"}
                className="flex max-w-full items-center gap-2 rounded-full bg-white/10 px-4 py-2 text-sm font-bold whitespace-nowrap transition hover:bg-white/20"
              >
                <Share2 size={16} className="shrink-0" /> Share playlist
              </button>
            )}
            {onEmbedPlayer && (
              <button
                type="button"
                onClick={onEmbedPlayer}
                aria-label="Embed this player — copy the embed code"
                className="flex max-w-full items-center gap-2 rounded-full bg-white/10 px-4 py-2 text-sm font-bold whitespace-nowrap transition hover:bg-white/20"
              >
                <Code2 size={16} className="shrink-0" /> Embed this player
              </button>
            )}
          </div>
        </div>
        {marketplace && (
          <div className="mt-3">
            <a
              href={marketplace.href}
              target="_blank"
              rel="noreferrer noopener"
              aria-label={marketplace.ariaLabel}
              className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-full border border-white/40 px-4 py-2 text-sm font-bold transition hover:border-white"
            >
              <Ticket size={18} className="shrink-0" /> {marketplace.label}
            </a>
            <p className="mt-2 max-w-xl text-xs text-[#b3b3b3]">
              {marketplace.warning}
            </p>
          </div>
        )}
      </div>


      <div className="px-4 pb-8 sm:px-6">
        {multiArtist ? (
          <>

            <h2 className="mt-1 flex items-center gap-2 text-lg font-bold sm:text-xl">
              <ListMusic size={22} className="text-[#1db954]" /> Lineup Mix
            </h2>
            {mix.length > 0 && (
            <p className="mt-1 text-sm text-[#b3b3b3]">
              {artists.length > 18
                ? `Lineup Mix · ${inMixCount} of ${totalActs} listed acts in this mix (${mix.length} tracks), sampled evenly across the whole bill — every act's sampler is below.`
                : `${inMixCount} of ${mixArtists.length} listed artists in this mix, as listed by ${sourcesText} · ${shuffleOn ? "shuffled" : "billing order"}.`}
              {lineupStatus === "partial"
                ? " Lineup as listed so far — this bill may still be growing."
                : ""}
            </p>
            )}
            {missingArtists.length > 0 && !lineupQuery.isPending &&
              emptyOutcome(lineupEmptyInfo) === "checked" && (
              <p className="mt-1 text-sm text-[#b3b3b3]">
                {copy.emptyFor(missingArtists.join(", "), lineupEmptyInfo)}
              </p>
            )}
            {unknownArtists.length > 0 && mix.length > 0 && !lineupQuery.isPending && (
              <p role="status" className="mt-1 text-sm text-[#b3b3b3]">
                {unknownArtists.length === 1
                  ? anyTimeout
                    ? "1 artist didn't load in time for this mix"
                    : "1 artist didn't load for this mix"
                  : anyTimeout
                    ? `${unknownArtists.length} artists didn't load in time for this mix`
                    : `${unknownArtists.length} artists didn't load for this mix`}{" "}
                — their samplers below retry on their own, or{" "}
                <button
                  type="button"
                  onClick={() => void lineupQuery.refetch()}
                  disabled={lineupQuery.isFetching}
                  className="font-bold text-white underline underline-offset-4 disabled:opacity-50"
                >
                  {lineupQuery.isFetching ? "retrying…" : "try the mix again"}
                </button>
                .
              </p>
            )}

            {/* P0-3: no Play/Pause-mix pill — the hero circle above is the
                one context toggle for this queue; the stack is transport. */}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={shuffleOn}
                disabled={mix.length === 0}
                onClick={() => {
                  if (shuffleOn) setShuffleSeed((s) => s + 1);
                  else {
                    setShuffleOn(true);
                    setShuffleSeed(Date.now() % 100000);
                  }
                }}
                className={`flex items-center gap-2 rounded-full px-4 py-2.5 text-sm font-bold transition disabled:opacity-40 ${shuffleOn ? "bg-white text-black" : "bg-white/10 hover:bg-white/20"}`}
              >
                <Shuffle size={15} /> {shuffleOn ? "Reshuffle" : "Shuffle"}
              </button>
              {shuffleOn && mix.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShuffleOn(false)}
                  className="rounded-full px-3 py-2.5 text-sm font-bold text-[#b3b3b3] underline-offset-4 transition hover:text-white hover:underline"
                >
                  Back to billing order
                </button>
              )}
              {mix.length > 0 && (
                <span className="hidden text-sm text-[#b3b3b3] sm:inline">{mix.length} tracks</span>
              )}
            </div>

            {lineupQuery.isPending && copy.capability !== "off" ? (
              <p className="mt-4 flex items-center gap-2 text-sm text-[#b3b3b3]">
                <Disc3 size={18} className="animate-spin text-[#1db954]" /> Building the Lineup
                Mix from {mixArtists.length} artists…
              </p>
            ) : mix.length === 0 ? (
              unknownArtists.length > 0 || lineupQuery.isError ? (
                <div role="status" className="mt-4 rounded-lg bg-[#1f1f1f] p-5">
                  <p className="font-bold">
                    {unknownArtists.length > 0 && anyTimeout
                      ? "Couldn't load previews in time"
                      : "Couldn't load previews just now"}
                  </p>
                  <p className="mt-1 text-sm text-[#b3b3b3]">
                    {unknownArtists.length > 0
                      ? anyTimeout
                        ? "The mix timed out — that doesn't mean there are no previews. Individual samplers below retry on their own."
                        : "Some previews couldn't be checked — that doesn't mean there are none. Individual samplers below retry on their own."
                      : "Individual samplers are below."}
                  </p>
                  <button
                    type="button"
                    onClick={() => void lineupQuery.refetch()}
                    disabled={lineupQuery.isFetching}
                    className="mt-3 rounded-full bg-white px-4 py-2 text-sm font-bold text-black transition hover:scale-[1.03] disabled:opacity-50"
                  >
                    {lineupQuery.isFetching ? "Retrying…" : "Try again"}
                  </button>
                </div>
              ) : (
              <div className="mt-4 rounded-lg bg-[#1f1f1f] p-5">
                <p className="font-bold">{copy.emptyFor(event.artist, lineupEmptyInfo)}</p>
                {anySectionTracks && (
                  <p className="mt-1 text-sm text-[#b3b3b3]">Individual samplers are below.</p>
                )}
              </div>
              )
            ) : (
              <ol className="mt-2">
                {displayMix.map((t, i) => {
                  const currentIdx = isMixQueue
                    ? nowPlaying.tracks.findIndex(
                        (x) => x.key === t.key,
                      )
                    : -1;
                  const isCurrent = isMixQueue && currentIdx === nowPlaying.index;
                  return (
                    <TrackRow
                      key={t.key}
                      track={t}
                      position={i + 1}
                      isCurrent={isCurrent}
                      isPlaying={Boolean(isMixQueue && nowPlaying.playing)}
                      onPlay={() =>
                        isCurrent
                          ? onTogglePlayPause()
                          : onPlayTracks(event, displayMix, i, mixLabel)
                      }
                    />
                  );
                })}
              </ol>
            )}

            <div
              className="spotify-scroll -mx-4 mt-10 flex gap-2 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0"
              role="group"
              aria-label="Lineup artists"
            >
              {artists.map((a) => (
                <button
                  key={a}
                  type="button"
                  onClick={() => {
                    const reduceMotion = window.matchMedia(
                      "(prefers-reduced-motion: reduce)",
                    ).matches;
                    sectionRefs.current.get(a)?.scrollIntoView({
                      behavior: reduceMotion ? "auto" : "smooth",
                      block: "start",
                    });
                  }}
                  className="flex shrink-0 items-center gap-2 rounded-full bg-white/10 py-1 pr-3 pl-1 text-sm font-medium whitespace-nowrap transition hover:bg-white/20"
                >
                  <ArtistAvatar artist={a} imageMap={allImages} />
                  {a}
                </button>
              ))}
            </div>

            <h2 className="mt-4 text-xl font-bold">Artist by artist</h2>
            <p className="mt-1 text-sm text-[#b3b3b3]">
              {anySectionTracks ||
              (lineupQuery.isPending && copy.capability !== "off")
                ? "Every listed artist's own sampler, in billing order."
                : "Every listed artist, in billing order."}
            </p>
            <div className="mt-2">
              {artists.map((a, i) => (
                <ArtistSection
                  key={a}
                  artist={a}
                  billingIndex={i}
                  prefetched={results.find((r) => r.artist === a)}
                  imageMap={allImages}
                  event={event}
                  nowPlaying={nowPlaying}
                  onPlayTracks={onPlayTracks}
                  onTogglePlayPause={onTogglePlayPause}
                  providers={detailProviders}
                  onProvidersSeen={onProvidersSeen}
                  lineupPending={lineupQuery.isFetching && mixArtists.includes(a)}
                  onTimeoutRecovered={healTimeoutArtist}
                  sectionRef={(el) => {
                    if (el) sectionRefs.current.set(a, el);
                  }}
                />
              ))}
            </div>
          </>
        ) : (
          <>
            {event.isFestival && (
              <div className="mb-3 rounded-lg bg-[#1f1f1f] p-3 text-sm text-[#b3b3b3]">
                <p>
                  {billUnchecked
                    ? `We couldn't check the full lineup on ${event.source} just now, so only the headliner is shown here — the full festival lineup may already be listed there.`
                    : canFetchBill && billQuery.isPending
                      ? "Only the headliner is in this listing so far — checking the festival page for the full lineup…"
                      : `Only the headliner is listed by ${event.source} so far — the full festival lineup isn't in the listing yet.`}
                </p>
                {billUnchecked && (
                  <button
                    type="button"
                    onClick={() => billQuery.refetch()}
                    disabled={billQuery.isFetching}
                    className="mt-3 rounded-full border border-[#727272] px-4 py-2 text-sm font-bold text-white transition hover:border-white disabled:opacity-50"
                  >
                    {billQuery.isFetching ? "Checking the festival page…" : "Try again"}
                  </button>
                )}
              </div>
            )}
            <h2 className="flex items-center gap-2 text-lg font-bold sm:text-xl">
              <ListMusic size={22} className="text-[#1db954]" />{" "}
              {singleTracks.length > 0 ||
              (audioQuery.isPending && copy.capability !== "off")
                ? "Hear them first"
                : "Music previews"}
            </h2>
            {copy.intro && (
              <p className="mt-1 hidden text-sm text-[#b3b3b3] sm:block">
                Tap play for a quick taste of {event.artist} before you buy — {copy.intro}
              </p>
            )}

            {audioQuery.isPending && copy.capability !== "off" ? (
              <p className="mt-4 flex items-center gap-2 text-sm text-[#b3b3b3]">
                <Disc3 size={18} className="animate-spin text-[#1db954]" /> Building the sampler…
              </p>
            ) : singleTracks.length === 0 ? (
              <div className="mt-4 rounded-lg bg-[#1f1f1f] p-5">
                <p className="font-bold">
                  {emptyOutcome(singleEmptyInfo) === "checked" &&
                  /tribute|salute to|music of/i.test(`${event.name} ${event.artist}`)
                    ? `Tribute act — no exact-match audio for ${event.artist}`
                    : copy.emptyFor(event.artist, singleEmptyInfo)}
                </p>
                {emptyOutcome(singleEmptyInfo) === "checked" && (
                  <p className="mt-1 text-sm text-[#b3b3b3]">
                    Nothing matched exactly — and we won't substitute another artist's music.
                  </p>
                )}
              </div>
            ) : (
              <ol className="mt-2">
                {singleTracks.map((t, i) => (
                  <TrackRow
                    key={t.key}
                    track={t}
                    position={i + 1}
                    isCurrent={
                      isSingleQueue && nowPlaying.tracks[nowPlaying.index]?.key === t.key
                    }
                    isPlaying={Boolean(isSingleQueue && nowPlaying.playing)}
                    onPlay={() =>
                      isSingleQueue && nowPlaying.tracks[nowPlaying.index]?.key === t.key
                        ? onTogglePlayPause()
                        : onPlayTracks(event, singleTracks, i, singleLabel)
                    }
                  />
                ))}
              </ol>
            )}
            {canFetchBill && !event.isFestival && (
              <button
                type="button"
                onClick={() =>
                  billUnchecked ? billQuery.refetch() : setBillRequested(true)
                }
                disabled={billQuery.isFetching}
                className="mt-4 rounded-full border border-[#727272] px-4 py-2 text-sm font-bold transition hover:border-white disabled:opacity-50"
              >
                {billQuery.isFetching
                  ? "Checking the listing…"
                  : billUnchecked
                    ? "Couldn't check the full bill — try again"
                    : billRequested && billQuery.data
                      ? "No support acts listed on the event page"
                      : "Show full bill"}
              </button>
            )}
          </>
        )}

        {!multiArtist && <ListenMore artist={event.artist} />}
        {(visibleInfo?.genre ||
          mapsLinks(event) ||
          isPlaceholderVenue(event.venue) ||
          venueInfo ||
          event.doorNote ||
          venueSearch ||
          (event.priceUrl && event.price !== null && event.priceSource)) && (
          <div className="mt-10">
            <h2 className="text-lg font-bold">Venue &amp; links</h2>
            {visibleInfo?.genre && (
              <p className="mt-1 flex flex-wrap items-center gap-2 text-sm">
                <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-bold">
                  {visibleInfo.genre}
                </span>
                {visibleInfo.appleUrl && copy.artistLinkLabel(event.artist, "itunes") && (
                  <a
                    href={visibleInfo.appleUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="tap -mx-1 -my-2.5 inline-flex min-h-11 items-center px-1 font-bold text-white underline underline-offset-4"
                  >
                    {copy.artistLinkLabel(event.artist, "itunes")}
                  </a>
                )}
                {visibleInfo.deezerUrl && copy.artistLinkLabel(event.artist, "deezer") && (
                  <a
                    href={visibleInfo.deezerUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="tap -mx-1 -my-2.5 inline-flex min-h-11 items-center px-1 font-bold text-white underline underline-offset-4"
                  >
                    {copy.artistLinkLabel(event.artist, "deezer")}
                  </a>
                )}
              </p>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-3">
          {(() => {
            // Search-tier maps links (zz-maps-fix-1805 slice 1): no
            // street address exists in the data model, so both pills
            // search venue+city as listed and say so. Destination
            // only — no origin, no user location, and coordinates
            // never build a destination (a TBA venue gets no pin).
            // Both providers render together or neither does.
            // Slice 2: adapters never backfill searched-place
            // city/state; missing locality is null and yields no
            // link rather than a wrong-city search.
            const links = mapsLinks(event);
            if (!links) {
              return isPlaceholderVenue(event.venue) ? (
                <span className="text-sm text-[#b3b3b3]">
                  Venue to be announced.
                </span>
              ) : null;
            }
            return (
              <>
                {[links.google, links.apple].map((link) => (
                  <a
                    key={link.href}
                    href={link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex min-h-[44px] items-center gap-2 rounded-full border border-[#727272] px-4 py-2 text-sm font-bold transition hover:border-white"
                    aria-label={link.ariaLabel}
                  >
                    <MapPin size={16} /> {link.label}
                  </a>
                ))}
                <span className="text-xs text-[#b3b3b3]">
                  Street address not listed for this event.
                </span>
              </>
            );
          })()}
          {event.priceUrl && event.price !== null && event.priceSource && (
            <a
              href={outHref(event.priceUrl, event.priceSource, "price_pill")}
              target="_blank"
              rel={affiliateHref(event.priceUrl, event.priceSource, AFFILIATE_CONFIG).paid ? "sponsored noopener noreferrer" : "noreferrer"}
              className="flex items-center gap-2 rounded-full border border-[#727272] px-4 py-2 text-sm font-bold transition hover:border-white"
            >
              {priceLabel(event, { ignoreSoldOut: true })} <ExternalLink size={14} />
            </a>
          )}            </div>
            {/* Door info sits directly under the maps/directions
                info, inside the venue context (Kim, 2026-12-29):
                stated policy (own site, or labeled web search),
                per-show note, and the door-report form together —
                or, when nothing was found anywhere, the
                transparency note + contribution prompt. */}
            {venueInfo ? (
              <VenueInfoBlock
                info={venueInfo}
                sources={venueInfoSources}
                venue={event.venue}
                showDoorNote={event.doorNote}
                showDoorNoteSource={event.doorNoteSource}
              />
            ) : event.doorNote ? (
              <div className="mt-4 rounded-xl bg-[#181818] p-4">
                <h2 className="text-base font-bold">Good to know</h2>
                <p className="mt-1.5 text-sm text-[#b3b3b3]">
                  <span className="font-bold text-white">For this show:</span>{" "}
                  {event.doorNote}
                  {event.doorNoteSource
                    ? ` — as listed by ${event.doorNoteSource}`
                    : ""}
                </p>
              </div>
            ) : venueSearch ? (
              <VenueSearchNoteBlock
                venue={event.venue}
                search={venueSearch}
              />
            ) : null}
          </div>
        )}

      {visibleInfo && visibleInfo.albums.length > 0 && (
        <div className="mt-10">
          <h2 className="text-lg font-bold">Albums by {event.artist}</h2>
          <div className="spotify-scroll -mx-4 mt-3 flex gap-3 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0">
            {visibleInfo.albums.map((a) => (
              <a
                key={`${a.title}-${a.year ?? ""}`}
                href={a.url ?? visibleInfo.appleUrl ?? "#"}
                target="_blank"
                rel="noreferrer"
                className="w-32 shrink-0 rounded-lg bg-[#181818] p-2.5 transition hover:bg-[#282828]"
                aria-label={copy.albumAria(a.title, a.year)}
              >
                {a.artwork ? (
                  <img
                    src={a.artwork}
                    srcSet={imageSrcSet(a.artwork, [128, 256, 384]) ?? undefined}
                    sizes="128px"
                    width={128}
                    height={128}
                    alt={`${a.title} album artwork`}
                    loading="lazy"
                    decoding="async"
                    className="aspect-square w-full rounded-md object-cover"
                  />
                ) : (
                  <span aria-hidden className="block aspect-square w-full overflow-hidden rounded-md">
                    <PosterFallback name={a.title} />
                  </span>
                )}
                <span className="mt-2 line-clamp-2 block text-sm font-bold">{a.title}</span>
                <span className="block text-xs text-[#b3b3b3]">
                  {a.year ?? ""}
                  {a.trackCount ? ` · ${a.trackCount} songs` : ""}
                  {a.genre ? ` · ${a.genre}` : ""}
                </span>
              </a>
            ))}
          </div>
          {copy.albumsCredit && (
            <p className="text-xs text-[#8a8a8a]">{copy.albumsCredit}</p>
          )}
        </div>
      )}

        {event.isFestival && event.vlogEligible !== false && (
          <>
            <h2 className="mt-10 flex items-center gap-2 text-xl font-bold">
              <Video size={22} className="text-[#1db954]" /> Festival energy, on video
            </h2>
            <p className="mt-1 text-sm text-[#b3b3b3]">
              {copy.vlogCopy(
                event.date > isoOf(new Date()),
                String(event.editionYear ?? event.date.slice(0, 4)),
              )}
            </p>
            {vlogsQuery.isPending ? (
              <p className="mt-4 flex items-center gap-2 text-sm text-[#b3b3b3]">
                <Disc3 size={18} className="animate-spin text-[#1db954]" /> Finding festival
                videos…
              </p>
            ) : (vlogsQuery.data?.videos ?? []).length === 0 ? (
              <div className="mt-4 rounded-lg bg-[#1f1f1f] p-5">
                <p className="font-bold">No festival videos found yet.</p>
                <p className="mt-1 text-sm text-[#b3b3b3]">
                  No attendee videos found yet — this may be a first-year festival.
                </p>
                {vlogsQuery.data?.searchUrl && (
                  <a
                    href={vlogsQuery.data.searchUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-3 inline-flex items-center gap-2 rounded-full border border-[#727272] px-4 py-2 text-sm font-bold transition hover:border-white"
                  >
                    Search vlogs on YouTube <ExternalLink size={14} />
                  </a>
                )}
              </div>
            ) : (
              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                {(vlogsQuery.data?.videos ?? []).map((v) => (
                  <VlogCard key={v.videoId} video={v} />
                ))}
              </div>
            )}
          </>
        )}

        <footer className="mt-4 border-t border-[#2a2a2a] pt-4 text-xs leading-relaxed text-[#8a8a8a]">
          {copy.footer ? `${copy.footer} ` : ""}Listing via {event.source}
          {ticketSource !== event.source
            ? `; tickets via ${ticketSource}${ticketSource === "StubHub" ? " (resale)" : ""}`
            : ""}
          {lineupSources.length > 0 ? `; lineup as listed by ${sourcesText}` : ""}
          {event.price !== null
            ? event.priceSource
              ? `; ${event.priceSource === "Vivid Seats" ? "lowest resale price" : "listed price"} via ${event.priceSource}, before fees`
              : "; price via seller not listed, before fees"
            : ""}. Confirm
          date, price, and availability at the ticket link.
          <span className="mt-1 block">Encore · build {ENCORE_BUILD}</span>
        </footer>
      </div>
    </section>
  );
}

function VlogCard({ video }: { video: VideoItem }) {
  const candidates = [
    video.thumbnail,
    `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`,
  ].filter((u, i, arr): u is string => Boolean(u) && arr.indexOf(u) === i);
  const [failed, setFailed] = useState(0);
  const thumb = candidates[failed];
  return (
    <a
      href={video.url}
      target="_blank"
      rel="noreferrer"
      aria-label={`Watch vlog on YouTube: ${video.title}`}
      className="group overflow-hidden rounded-lg bg-[#181818] text-left transition hover:bg-[#282828]"
    >
      <span className="relative block">
        {thumb ? (
          <img
            src={thumb}
            srcSet={imageSrcSet(thumb) ?? undefined}
            sizes="(min-width: 640px) 50vw, 100vw"
            width={640}
            height={360}
            alt={`Video thumbnail: ${video.title}`}
            loading="lazy"
            decoding="async"
            className="aspect-video w-full object-cover"
            onError={() => setFailed((f) => f + 1)}
          />
        ) : (
          <span className="flex aspect-video w-full items-center justify-center bg-[#282828]">
            <Video size={32} className="text-[#b3b3b3]" />
          </span>
        )}
        <span className="absolute right-2 bottom-2 flex items-center gap-1 rounded-full bg-black/80 px-2.5 py-1 text-xs font-bold">
          YouTube <ExternalLink size={12} />
        </span>
        {video.duration && (
          <span className="absolute bottom-2 left-2 rounded bg-black/80 px-1.5 py-0.5 text-xs font-medium">
            {video.duration}
          </span>
        )}
      </span>
      <span className="block p-3">
        <span className="line-clamp-2 font-medium">{video.title}</span>
        <span className="mt-1 block text-sm text-[#b3b3b3]">
          {video.channel}
          {video.title.match(/20\d\d/)?.[0]
            ? ` · ${video.title.match(/20\d\d/)?.[0]} edition`
            : ""}
        </span>
      </span>
    </a>
  );
}

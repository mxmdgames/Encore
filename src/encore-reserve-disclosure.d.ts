// Types for encore-reserve-disclosure.js (plain JS, unit-tested as-is).
import type { EventsCoverage } from "./encore-api-shim.js";

export interface ReserveDisclosure {
  countSegment: string;
  denominatorExact: boolean;
  sentence: string | null;
  sentenceParts: { suburb: string | null; dice: string | null };
  truncated: true;
  reserveNote: "suburb" | "dice" | "suburb+dice" | null;
}

export function reserveDisclosure(
  coverage: EventsCoverage | null | undefined,
  opts?: {
    city?: string;
    effectiveQuery?: string;
    displayedCount?: number;
    rawCount?: number;
    isPlaceholderData?: boolean;
    clientNarrowing?: boolean;
  },
): ReserveDisclosure | null;

export interface ReserveAnnounceState {
  identity: string;
  scope: string;
  refreshGen: number;
  truncated: boolean;
  reserveNote: "suburb" | "dice" | "suburb+dice" | null;
  denominatorExact: boolean | null;
  flapTimes: number[];
}

export function nextReserveAnnouncement(
  prev: ReserveAnnounceState | null,
  next?: {
    identity?: string;
    scope?: string;
    refreshGen?: number;
    disclosure?: ReserveDisclosure | null;
    now?: number;
  },
): { kind: "full" | "delta" | null; text: string | null; state: ReserveAnnounceState };

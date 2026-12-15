// Types for source-state-vocab.js: the one scope-reason set +
// precedence shared by the shim's UI classification and
// observability's counter mapping (zz-state-vocab-audit.md M2/M3).
export declare const NOT_COVERED_REASONS: Set<string>;
export type EnvelopeSourceState =
  | "ok" | "empty" | "partial" | "down" | "timeout" | "not-covered";
export declare function isMaterialNote(
  note: string, status: string | null, reason: string | null): boolean;
export declare function classifyEnvelopeState(envelope?: {
  status?: string | null;
  degraded?: unknown;
  reason?: string | null;
  notes?: string[];
  material?: boolean;
} | null): EnvelopeSourceState | null;
export declare function counterOutcomeForState(
  state: string | null): string | null;

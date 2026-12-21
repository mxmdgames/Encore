export const UPDATES_PROMPT_KEY: string;
export interface UpdatesPromptState {
  signedUpKeys: string[];
  signedUpArtists: string[];
  signedUpVenues: string[];
}
export function promptKey(
  artist: string | null | undefined,
  venue: string | null | undefined,
): string;
export function readPromptState(
  storage: { getItem(key: string): string | null } | null,
): UpdatesPromptState;
export function shouldPrompt(args: {
  state: UpdatesPromptState;
  artist?: string | null;
  venue?: string | null;
  key?: string;
}): boolean;
export function peekPrompt(
  artist?: string | null,
  venue?: string | null,
): boolean;
export function hasAnySignup(): boolean;
export function recordSignup(
  artist?: string | null,
  venue?: string | null,
  scope?: "artist" | "venue" | "both",
): void;

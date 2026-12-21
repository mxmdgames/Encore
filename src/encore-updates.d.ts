export const UPDATES_PROMPT_KEY: string;
export interface UpdatesPromptState {
  signedUpKeys: string[];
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
  sessionShown: boolean;
  key?: string;
}): boolean;
export function peekPrompt(key?: string): boolean;
export function markPromptShown(): void;
export function recordSignup(key?: string): void;

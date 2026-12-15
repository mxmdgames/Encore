export const UPDATES_PROMPT_KEY: string;
export const DISMISS_COOLDOWN_MS: number;
export interface UpdatesPromptState {
  signedUp: boolean;
  dismissedAt: number | null;
}
export function readPromptState(
  storage: { getItem(key: string): string | null } | null,
): UpdatesPromptState;
export function shouldPrompt(args: {
  state: UpdatesPromptState;
  now: number;
  sessionShown: boolean;
}): boolean;
export function claimPrompt(now?: number): boolean;
export function recordDismissal(now?: number): void;
export function recordSignup(): void;

// Heart-triggered email-updates prompt state (client).
//
// Extremely unintrusive by design: the prompt may appear ONLY
// right after a heart/save, at most once per session, never after
// signup, and not for 30 days after a dismissal. State lives in
// localStorage (encore:updates-prompt); the email itself is never
// stored client-side beyond the submit.

export const UPDATES_PROMPT_KEY = "encore:updates-prompt";
export const DISMISS_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;

let shownThisSession = false;

export function readPromptState(storage) {
  try {
    const raw = storage?.getItem(UPDATES_PROMPT_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return {
      signedUp: Boolean(parsed?.signedUp),
      dismissedAt: typeof parsed?.dismissedAt === "number" ? parsed.dismissedAt : null,
    };
  } catch {
    return { signedUp: false, dismissedAt: null };
  }
}

/** Pure gate: may the prompt show after this heart? */
export function shouldPrompt({ state, now, sessionShown }) {
  if (sessionShown) return false;
  if (state.signedUp) return false;
  if (state.dismissedAt && now - state.dismissedAt < DISMISS_COOLDOWN_MS)
    return false;
  return true;
}

function browserStorage() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/** Call after a successful heart. Returns true once per session max. */
export function claimPrompt(now = Date.now()) {
  const state = readPromptState(browserStorage());
  if (!shouldPrompt({ state, now, sessionShown: shownThisSession }))
    return false;
  shownThisSession = true;
  return true;
}

export function recordDismissal(now = Date.now()) {
  try {
    browserStorage()?.setItem(
      UPDATES_PROMPT_KEY,
      JSON.stringify({ dismissedAt: now }),
    );
  } catch { /* storage blocked: session gate still applies */ }
}

export function recordSignup() {
  try {
    browserStorage()?.setItem(
      UPDATES_PROMPT_KEY,
      JSON.stringify({ signedUp: true }),
    );
  } catch { /* ignore */ }
}

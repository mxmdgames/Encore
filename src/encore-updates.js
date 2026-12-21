// Heart-triggered email-updates prompt state (client).
//
// The prompt may appear ONLY right after a heart/save, at most
// once per session, and not again for an artist/venue the user
// already signed up for on this device. Dismissing it only ends
// it for the session: hearting a show in a later session is a
// fresh signal of interest, so the prompt may return then.
// (The old gate also suppressed for 30 days after any dismissal
// and forever after any signup, which read as "heart does
// nothing" — especially for signups made while email delivery
// was broken and never confirmed. Hence the v2 key: pre-fix
// signedUp/dismissedAt state no longer suppresses the prompt.)
// State lives in localStorage; the email itself is never stored
// client-side beyond the submit.

export const UPDATES_PROMPT_KEY = "encore:updates-prompt-v2";

let shownThisSession = false;

/** Stable per-artist/venue key for "already signed up" checks. */
export function promptKey(artist, venue) {
  const norm = (s) =>
    String(s ?? "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  return `${norm(artist)}|${norm(venue)}`;
}

export function readPromptState(storage) {
  try {
    const raw = storage?.getItem(UPDATES_PROMPT_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return {
      signedUpKeys: Array.isArray(parsed?.signedUpKeys)
        ? parsed.signedUpKeys.filter((k) => typeof k === "string")
        : [],
    };
  } catch {
    return { signedUpKeys: [] };
  }
}

/** Pure gate: may the prompt show after this heart? */
export function shouldPrompt({ state, sessionShown, key }) {
  if (sessionShown) return false;
  if (key && state.signedUpKeys.includes(key)) return false;
  return true;
}

function browserStorage() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * May the prompt show for this artist/venue right now?
 * Does NOT consume the once-per-session slot — call
 * markPromptShown() only when the prompt actually renders, so a
 * failed/unconfigured status check never eats the one chance.
 */
export function peekPrompt(key) {
  const state = readPromptState(browserStorage());
  return shouldPrompt({ state, sessionShown: shownThisSession, key });
}

/** Consume the once-per-session slot; call when prompt renders. */
export function markPromptShown() {
  shownThisSession = true;
}

export function recordSignup(key) {
  if (!key) return;
  try {
    const storage = browserStorage();
    const state = readPromptState(storage);
    if (!state.signedUpKeys.includes(key)) {
      state.signedUpKeys.push(key);
      storage?.setItem(UPDATES_PROMPT_KEY, JSON.stringify(state));
    }
  } catch { /* ignore */ }
}

// The session marker distinguishes a clean application end from a crash.
// It is stored in the portable data folder so a forced process termination
// keeps the last "running" state even when the Chromium profile cache is lost.
export const SESSION_STATE_KEY = 'formnaro-session-state-v1';
const SESSION_STATE_FORMAT = 'FormnaroSessionState';

export function readSessionState(storage) {
  try {
    const raw = storage?.getItem?.(SESSION_STATE_KEY);
    if (typeof raw !== 'string' || !raw) return null;
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if (value.format !== SESSION_STATE_FORMAT || value.version !== 1 || typeof value.dirty !== 'boolean') return null;
    return { dirty: value.dirty };
  } catch {
    return null;
  }
}

export function writeSessionState(storage, { dirty }) {
  try {
    storage?.setItem?.(
      SESSION_STATE_KEY,
      JSON.stringify({ format: SESSION_STATE_FORMAT, version: 1, dirty: dirty === true }),
    );
    return true;
  } catch {
    return false;
  }
}

// A deliberate renderer reload must keep the current project. After a crash the
// previous process could not mark itself clean, so its dirty marker restores
// the last fully written autosave. A normal start after a clean end keeps the
// welcome screen and only offers the autosave through its own button.
export function shouldRestoreRecovery({ navigationType, previousSession } = {}) {
  return navigationType === 'reload' || previousSession?.dirty === true;
}

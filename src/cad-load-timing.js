// Disabled-by-default load diagnostics. They record only coarse phase marks so
// a reproducible run can compare read/validate, native preparation, display and
// first-frame boundaries without changing normal behaviour.
const hasWindow = typeof window !== 'undefined';
const enabled =
  hasWindow && (new URLSearchParams(window.location.search).has('load-timing') || window.__formnaroLoadTiming === true);
const clock = () => globalThis.performance?.now?.() ?? Date.now();
let session = 0;
let records = [];
let last = null;
let active = false;

export const loadTimingEnabled = () => enabled;

export function beginLoadTiming(label = 'project') {
  if (!enabled) return null;
  if (active) {
    markLoadPhase('source', { label });
    return session;
  }
  active = true;
  session++;
  records = [{ session, phase: 'begin', label, at: clock() }];
  return session;
}

export function markLoadPhase(phase, detail = {}) {
  if (!enabled) return;
  records.push({ session, phase, at: clock(), ...detail });
}

export function endLoadTiming(detail = {}) {
  if (!enabled) return null;
  markLoadPhase('end', detail);
  const start = records[0]?.at ?? clock();
  const result = { session, durationMs: clock() - start, records: records.slice() };
  last = result;
  active = false;
  return result;
}

export function loadTimingRecords() {
  return records.length ? records.slice() : (last?.records ?? []);
}

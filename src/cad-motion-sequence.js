import { compileCadJointMotion } from './cad-joints-data.js';

const MAX_FRAMES = 2000, MAX_VALUES = 60000, MAX_MATRICES = 16384;
const id = { type: 'string', minLength: 1, maxLength: 200 };
const ids = (maxItems) => ({ type: 'array', uniqueItems: true, minItems: 1, maxItems, items: id });
export const CAD_MOTION_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['revision', 'jointIds', 'frames'],
  description: 'One numeric row per pose, columns in jointIds order (degrees/mm). Max 60000 values. Steps are discrete, not a collision test. Use finalCommand in a separate preview to commit the last pose.',
  properties: {
    revision: id,
    jointIds: ids(256),
    frames: { type: 'array', minItems: 1, maxItems: MAX_FRAMES,
      items: { type: 'array', minItems: 1, maxItems: 256, items: { type: 'number' } } },
    rootIds: { ...ids(64), description: 'Optional root world transforms in this order. Max 16384 matrices.' },
    sampleEvery: { type: 'integer', minimum: 1, maximum: MAX_FRAMES, description: 'Report every nth frame and always the last. All rows are evaluated.' },
    fps: { type: 'number', minimum: 1, maximum: 120, description: 'If supplied, temporarily play in the 3D view at this target rate, up to 300 seconds. Otherwise evaluate only.' },
  },
};

function invalid(message) {
  throw Object.assign(Error(message), { code: 'MOTION_INVALID' });
}
function checkIds(list, limit) {
  if (!Array.isArray(list) || !list.length || list.length > limit || new Set(list).size !== list.length ||
      list.some((v) => typeof v !== 'string' || !v.trim() || v.length > 200))
    invalid('Eindeutige Gelenk- und Teilkennungen angeben.');
}
export function validateMotionSequence(request) {
  if (!request || Object.getPrototypeOf(request) !== Object.prototype ||
      Object.keys(request).some(k => !Object.hasOwn(CAD_MOTION_SCHEMA.properties, k)) ||
      typeof request.revision !== 'string' || !request.revision.trim() || request.revision.length > 200)
    invalid('Aktuelle Revision und ausschließlich Felder der Bewegungsfolge angeben.');
  const { jointIds, frames, rootIds, sampleEvery = 1, fps } = request;
  checkIds(jointIds, 256);
  if (rootIds !== undefined) checkIds(rootIds, 64);
  if (!Array.isArray(frames) || !frames.length || frames.length > MAX_FRAMES ||
      frames.length * jointIds.length > MAX_VALUES) invalid('1–2000 Stellungen mit insgesamt höchstens 60000 Werten angeben.');
  if (!Number.isSafeInteger(sampleEvery) || sampleEvery < 1 || sampleEvery > MAX_FRAMES ||
      (1 + Math.ceil((frames.length - 1) / sampleEvery)) * (rootIds?.length ?? 0) > MAX_MATRICES)
    invalid('Ausgabe zu groß oder ungültiger Bildabstand. sampleEvery erhöhen oder weniger Teile wählen.');
  if (fps !== undefined && (!Number.isFinite(fps) || fps < 1 || fps > 120 || frames.length / fps > 300))
    invalid('Für die Wiedergabe 1–120 Bilder pro Sekunde und höchstens 300 Sekunden wählen.');
  for (const [i,row] of frames.entries()) {
    if (!Array.isArray(row) || row.length !== jointIds.length || !Array.from(row).every(Number.isFinite))
      invalid('Bild ' + (i + 1) + ' benötigt genau einen endlichen Zahlenwert je Gelenk.');
  }
  return structuredClone(request);
}

const pause = (ms, signal) => new Promise(resolve => {
  function done() {
    clearTimeout(timer);
    signal.removeEventListener('abort', done);
    resolve();
  }
  const timer = setTimeout(done, ms);
  signal.addEventListener('abort', done, { once: true });
});

// Operates only on one immutable store snapshot. The normal preview/apply
// transaction is deliberately separate, even after successful playback.
export async function evaluateMotionSequence(project, request, { currentRevision, signal, view }) {
  const { revision, jointIds, frames, rootIds = [], sampleEvery = 1, fps } = request;
  if (fps && !view) invalid('Die 3D-Ansicht ist für die Wiedergabe erforderlich.');
  const current = () => {
    if (signal.aborted) throw Object.assign(Error('Bewegungsfolge abgebrochen.'), { code: 'ABORTED', name: 'AbortError' });
    if (currentRevision() !== revision) throw Object.assign(Error('Modell während der Bewegungsfolge geändert.'), { code: 'STALE_REVISION' });
  };
  current();
  const nodes = new Map(project.nodes.map(n => [n.id, n]));
  if (rootIds.some(k => !nodes.has(k))) invalid('Unbekanntes Hauptteil in rootIds.');
  const motion = compileCadJointMotion(project);
  const samples = [];
  let values, last, displayed = false;
  const start = performance.now();
  let yielded = start;
  try {
    for (let i = 0; i < frames.length; ++i) {
      current();
      values = jointIds.map((jointId,j) => ({ jointId, value: frames[i][j] }));
      try {
        last = motion.preview(values);
      } catch (e) {
        throw Object.assign(Error('Bild ' + (i + 1) + ': ' + e.message), { code: e.code ?? 'MOTION_INVALID', cause: e });
      }
      if (rootIds.length && (i % sampleEvery === 0 || i === frames.length - 1)) {
        const placed = new Map(last.placements.map(p => [p.rootId, p.transform]));
        samples.push({ frame: i + 1, transforms: rootIds.map(k => [...(placed.get(k) ?? nodes.get(k).transform)]) });
      }
      if (fps) {
        displayed = true;
        view.setJointPreview(last.placements);
        current();
        await pause(Math.max(0, start + (i + 1) * 1000 / fps - performance.now()), signal);
      } else if (performance.now() - yielded >= 25) {
        await pause(0, signal);
        yielded = performance.now();
      }
    }
    current();
    return { revision, modelChanged: false, frameCount: frames.length, played: displayed,
      elapsedMs: Math.round(performance.now() - start), rootIds, samples, finalValues: last.values,
      finalCommand: { op: 'joint', action: 'move', values },
      scope: 'Discrete kinematics only. One-based frames, column-major world matrices in mm. No collision or load check.' };
  } finally {
    if (displayed) view.clearJointPreview({ restore: true });
  }
}

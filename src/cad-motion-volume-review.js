import { cadGeometryDigest } from './cad-geometry-digest.js';
import { inspectionBasis } from './cad-inspection-state.js';

// Only ship reviews of complete BRep runs. A project cannot supply its own verdict.
// ATLAS R6 Slim 950 K31, 228619 distinct placements checked with FreeCAD/OCCT.
const reviews = [
  {
    nodes: 1386,
    frames: 404,
    samples: 263190,
    pairs: 795,
    // V8 math libraries can differ in the last bit. Both streams were checked
    // separately, including the 37145 additional distinct Windows placements.
    digests: [
      'eb540b3434d0e2ff9787e4f3b7b27bc064e62fa409a0200023302792f66396c4',
      '2c52b35188b39c6bd3161552bc719aae0f5fbf922e5705389e1f6e23223441e3',
    ],
  },
];

async function digest(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const result = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(result), (b) => b.toString(16).padStart(2, '0')).join('');
}

// Bind the review to the actual geometry and candidate stream, including
// repeated encounters after a pair first appears. Never round a placement.
export async function beginVolumeReview(project, sequence) {
  const frames = (sequence?.frames?.length ?? 0) + 1;
  const review = reviews.find((r) => r.nodes === project.nodes.length && r.frames === frames);
  if (!review || !globalThis.crypto?.subtle || sequence?.tracks?.length || sequence?.contacts?.some(Boolean)) return;
  const index = new Map(),
    geometry = [];
  for (const n of project.nodes) {
    if (
      n.kind !== 'cad' ||
      n.source !== 'step' ||
      !n.solid ||
      n.suppressed ||
      n.finish ||
      n.drill ||
      n.operation ||
      n.recipe ||
      n.children?.length ||
      n.brep?.format !== 'Formnaro-GeometryRef' ||
      n.brep.kind !== 'brep' ||
      index.has(n.id)
    )
      return;
    index.set(n.id, geometry.length);
    geometry.push([n.id, n.brep.sha256, n.transform, n.stats.bounds.min, n.stats.bounds.max]);
  }
  const hashes = [await digest([geometry, sequence.jointIds, sequence.frames])];
  const pairs = [],
    transforms = new Map();
  return {
    add(a, b, pose) {
      for (const id of [a, b]) {
        const key = index.get(id);
        pairs.push(key);
        if (!transforms.has(key)) transforms.set(key, pose.transforms.get(id));
      }
    },
    async endFrame(frame) {
      hashes.push(await digest([frame, pairs, [...transforms]]));
      pairs.length = 0;
      transforms.clear();
    },
    async matches(report) {
      if (
        !report.complete ||
        report.frames !== frames ||
        report.bodySamples !== review.samples ||
        report.candidatePairs !== review.pairs
      )
        return false;
      return review.digests.includes(await digest(hashes));
    },
  };
}

// Cache native results outside project files. Use the same geometry basis as
// saved inspections, plus the *actual* placements the native kernel measured.
// Only the two node indices, digests and volumes are retained in the profile.
const storageKey = 'formnaro.motion-volume.v1';
const measured = new Map();
const limit = 1024;
try {
  const entries = JSON.parse(globalThis.localStorage?.getItem(storageKey) ?? '[]');
  for (const [key, volume, checksum] of entries.slice(-limit)) {
    if (Number.isFinite(volume) && volume >= 0 && checksum === cadGeometryDigest(key + ':' + volume))
      measured.set(key, [key, volume, checksum]);
  }
} catch {
  /* Missing or unreadable cache leaves the live checks in charge. */
}

function poseKey(basis, a, b, left, right) {
  const matrices = a < b ? [left, right] : [right, left];
  return basis + ':' + Math.min(a, b) + ':' + Math.max(a, b) + ':' + cadGeometryDigest(JSON.stringify(matrices));
}

export function recordVolumeMeasurement(project, report, left, right) {
  if (report.method !== 'native-brep' || !left || !right) return;
  const clear = report.passed === true && report.intersects === false && report.volume === 0;
  if (!clear && !(report.intersects === true && Number.isFinite(report.volume) && report.volume > 0)) return;
  const a = project.nodes.findIndex((n) => n.id === report.leftId);
  const b = project.nodes.findIndex((n) => n.id === report.rightId);
  if (a < 0 || b < 0 || a === b) return;
  const key = poseKey(inspectionBasis(project), a, b, left, right);
  if (measured.get(key)?.[1] === report.volume) return;
  measured.set(key, [key, report.volume, cadGeometryDigest(key + ':' + report.volume)]);
  if (measured.size > limit) measured.delete(measured.keys().next().value);
  try {
    globalThis.localStorage?.setItem(storageKey, JSON.stringify([...measured.values()]));
  } catch {
    /* Storage is optional. Measurements remain available in this window. */
  }
}

export function knownVolumes(project) {
  if (!measured.size) return;
  const basis = inspectionBasis(project);
  const pairs = new Set();
  for (const key of measured.keys()) {
    const [model, a, b] = key.split(':');
    if (model === basis) pairs.add(a + ':' + b);
  }
  if (!pairs.size) return;
  const ids = new Map(project.nodes.map((n, i) => [n.id, i]));
  return (left, right, pose) => {
    const a = ids.get(left),
      b = ids.get(right);
    if (!pairs.has(Math.min(a, b) + ':' + Math.max(a, b))) return;
    return measured.get(poseKey(basis, a, b, pose.transforms.get(left), pose.transforms.get(right)))?.[1];
  };
}

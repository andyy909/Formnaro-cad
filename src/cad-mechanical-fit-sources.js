import { Vector3, Matrix4 } from 'three';
import { defaults, threadDimensions, validParameters } from './parameters.js';
import { multiplyCadMatrices } from './cad-affine.js';

const eps = 1e-8;
const invalid = (reason) => ({ reason });
function basis(matrix) {
  const [x, y, z] = [0, 4, 8].map((i) => new Vector3().fromArray(matrix, i));
  const scales = [x.length(), y.length(), z.length()];
  if (scales.some((v) => !Number.isFinite(v) || v <= 0)) return null;
  x.normalize();
  y.normalize();
  z.normalize();
  if (Math.max(Math.abs(x.dot(y)), Math.abs(x.dot(z)), Math.abs(y.dot(z))) > eps) return null;
  return { x, y, z, center: new Vector3().fromArray(matrix, 12), scales, mirrored: x.clone().cross(y).dot(z) < 0 };
}
function activeChildren(root) {
  return (root.children ?? []).filter((n) => !n.suppressed);
}
function nativePart(node, mat, root) {
  if (node.source !== 'native' || !node.recipe) return null;
  const { type, size, params } = node.recipe;
  const p = { ...defaults(type), ...params };
  const thread = type === 'nut' || type === 'thread';
  const hole = node.solid === false;
  let inner;
  if (thread) {
    if (hole ? p.kind !== 'cutter' : !['external', 'nut'].includes(p.kind)) return null;
    inner = p.kind !== 'external';
  } else if (type === 'cylinder') inner = hole;
  else if (!hole && (type === 'tube' || (type === 'gear' && p.bore > 0))) inner = true;
  else return null;
  const base = { node, root, inner, isThread: thread };
  if (
    !Array.isArray(size) ||
    size.length !== 3 ||
    !size.every((v) => Number.isFinite(v) && v > 0) ||
    !validParameters({ type, params: p })
  )
    return { ...base, reason: 'Keine vollständigen nativen Abmessungen.' };
  const axis = basis(mat);
  if (!axis) return { ...base, reason: 'Schief transformierte oder entartete Quelle.' };
  const [sx, sy, sz] = axis.scales;
  const round = type === 'tube' || type === 'cylinder';
  const [w, h, l] = size;
  const dx = round ? w : 1,
    dy = round ? h : 1;
  // Resizing uses measured BRep extents. Allow sub-micron numerical drift.
  const scaleRef = round ? 1 : type === 'gear' ? p.bore : p.diameter;
  if (Math.abs(dx * sx - dy * sy) * scaleRef > 1e-6)
    return { ...base, reason: 'Die Quelle hat keinen kreisförmigen Querschnitt.' };
  const radial = round ? (sx * dx) / Math.min(dx, dy) : sx;
  let radius,
    profile,
    lo = -l / 2,
    hi = l / 2,
    trimLo = 0,
    trimHi = 0;
  if (thread) {
    const td = threadDimensions(p);
    const handed = (p.hand === 'right') !== axis.mirrored;
    radius = (p.diameter / 2 + (inner ? 1 : -1) * p.clearance) * radial;
    lo = -p.length / 2;
    hi = p.length / 2;
    trimLo = trimHi = p.leadIn;
    profile = {
      profile: p.profile,
      hand: handed ? 'right' : 'left',
      starts: p.starts,
      diameter: p.diameter * radial,
      pitch: p.pitch * sz,
      lead: td.lead * sz,
      phase: p.phase,
      phaseOrigin: (lo - (p.pitch * p.phase) / 360) * sz,
      crest: td.crest * p.pitch * sz,
      flank: td.depth * Math.tan((td.angle * Math.PI) / 360) * sz,
      majorRadius: radius,
      minorRadius: radius - td.depth * radial,
      clearance: p.clearance * radial,
    };
    if (profile.minorRadius <= 0 || profile.flank <= 0 || profile.flank + profile.crest / 2 >= profile.pitch / 2)
      return { ...base, reason: 'Ungültiges Gewindeprofil.' };
    if (!inner && p.head !== 'none') base.headLength = p.headHeight * sz;
  } else if (type === 'gear') {
    radius = (p.bore * sx) / 2;
    lo = -p.thickness / 2;
    hi = p.thickness / 2 + (p.hubDiameter > 0 ? p.hubHeight : 0);
  } else {
    radius = (Math.min(w, h) / 2 - (type === 'tube' ? p.wall : 0)) * radial;
    if (p.edgeStyle !== 'none') {
      if (p.edgeScope !== 'top') trimLo = p.edgeSize;
      if (p.edgeScope !== 'bottom') trimHi = p.edgeSize;
    }
  }
  if (![lo, hi, radius].every(Number.isFinite) || radius <= 0 || hi - lo <= trimLo + trimHi)
    return { ...base, reason: 'Keine eindeutige zylindrische Eingriffszone.' };
  return {
    ...base,
    ...axis,
    profile,
    radius,
    lo: lo * sz,
    hi: hi * sz,
    start: (lo + trimLo) * sz,
    end: (hi - trimHi) * sz,
  };
}

// A cutter may extend far beyond the workpiece. A through hole is only
// certified over the intersection with its host, never over the tool length.
function trimHole(feature, positive, world) {
  if (
    positive.length !== 1 ||
    positive[0].source !== 'native' ||
    !['box', 'cylinder'].includes(positive[0].recipe?.type)
  )
    return 'Bohrung ohne eindeutig auswertbaren Quader oder Zylinder als Träger.';
  const host = positive[0],
    frame = basis(world(host)),
    { size, params } = host.recipe;
  if (!frame) return 'Schief transformierter Bohrungsträger.';
  const delta = feature.center.clone().sub(frame.center);
  const margin = params?.edgeStyle && params.edgeStyle !== 'none' ? params.edgeSize : 0;
  const directions = [frame.x, frame.y, frame.z];
  const along = directions.findIndex((d) => d.clone().cross(feature.z).length() <= eps);
  if (along < 0) return 'Schrägbohrung im Träger separat prüfen.';
  if (host.recipe.type === 'cylinder') {
    if (along !== 2) return 'Querbohrung durch einen Zylinder separat prüfen.';
    const radius = Math.min(...[0, 1].map((i) => (size[i] / 2 - margin) * frame.scales[i]));
    if (delta.clone().cross(feature.z).length() + feature.radius >= radius)
      return 'Bohrung verlässt den Zylindermantel.';
  }
  for (const [i, d] of directions.entries()) {
    const half = (size[i] * frame.scales[i]) / 2;
    if (i === along) {
      const mid = -delta.dot(feature.z);
      feature.hostSpan = [mid - half, mid + half];
      feature.lo = Math.max(feature.lo, mid - half);
      feature.hi = Math.min(feature.hi, mid + half);
      feature.start = Math.max(feature.start, feature.lo);
      feature.end = Math.min(feature.end, feature.hi);
    } else if (Math.abs(delta.dot(d)) + feature.radius >= half - margin * frame.scales[i])
      return 'Bohrungsumfang am Rand nicht nachweisbar.';
  }
  if (feature.end <= feature.start) return 'Das Schneidwerkzeug erreicht den Träger nicht.';
  return null;
}

// A union may add material inside a nut or remove its load-bearing surfaces.
// Test conservative sibling boxes in the feature frame, including group pose.
function checkSiblings(feature, siblings, world) {
  const inv = new Matrix4().makeBasis(feature.x, feature.y, feature.z).setPosition(feature.center).invert();
  for (const n of siblings) {
    const b = n.stats?.bounds;
    if (!b) return 'Keine lokalen Grenzen für eine benachbarte Gruppenquelle.';
    const m = inv.clone().multiply(new Matrix4().fromArray(world(n)));
    const lo = new Vector3(Infinity, Infinity, Infinity),
      hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (let i = 0; i < 8; i++) {
      const v = new Vector3(...[0, 1, 2].map((k) => (i & (1 << k) ? b.max : b.min)[k])).applyMatrix4(m);
      lo.min(v);
      hi.max(v);
    }
    const r = Math.hypot(Math.max(0, lo.x, -hi.x), Math.max(0, lo.y, -hi.y));
    if (r <= feature.radius + eps && hi.z > feature.lo && lo.z < feature.hi)
      return 'Weitere Gruppenquelle kann den Passbereich verändern.';
  }
  return null;
}

function features(root, mat) {
  if (root.source === 'native') return [nativePart(root, mat, root)].filter(Boolean);
  if (root.source !== 'group' || root.operation !== 'union') return [];
  const children = activeChildren(root),
    positive = children.filter((n) => n.solid !== false);
  const world = (n) => multiplyCadMatrices(mat, n.transform);
  return children
    .map((n) => {
      const part = nativePart(n, world(n), root);
      if (!part || part.reason) return part;
      if (n.solid === false) {
        part.reason =
          trimHole(part, positive, world) ??
          checkSiblings(
            part,
            children.filter((v) => v !== n && v.solid === false),
            world,
          );
      } else {
        part.reason = checkSiblings(
          part,
          children.filter((v) => v !== n),
          world,
        );
      }
      return part;
    })
    .filter(Boolean);
}
export function fitFeatures(node) {
  return features(node,node.transform);
}

export function identifyFit(left, right, placements) {
  const [a, b] = [left, right].map((n) => features(n, placements.get(n.id) ?? n.transform));
  const matches = [];
  for (const x of a)
    for (const y of b) {
      if (x.inner === y.inner || x.isThread !== y.isThread) continue;
      matches.push(x.inner ? [y, x] : [x, y]);
      if (matches.length > 1) return invalid('Mehrere passende Quellen. Eindeutiges Bauteilpaar wählen.');
    }
  if (!matches.length) return invalid('Keine eindeutigen nativen Quellen für Welle und Bohrung oder passende Gewinde.');
  const [[shaft, bore]] = matches;
  if (shaft.reason || bore.reason) return invalid(shaft.reason || bore.reason);
  return { shaft, bore };
}

import { Matrix4, Vector3 } from 'three';
import { cadJointProblems, compileCadJointMotion } from './cad-joints-data.js';

const sides = [-1, 1];
const near = (a, b) => Math.abs(a - b) <= 0.01;
const inside = (x, [lo, hi]) => x >= lo - 0.01 && x <= hi + 0.01;
const range = (x, d) => [x - d, x + d];
const names = ['Links', 'Rechts'];
const rad = Math.PI / 180;
const box = (name, size, pos) => ({ op: 'create', type: 'box', name, size, pos, solid: true });

export function planarTasks(seed = 1, brief = 'user') {
  const offset = (seed - 1) % 7 - 3;
  const cases = [
    ['gate', 'Zweiflügelige Sperre', 44, 26, 75, [0, 0], [29, 28], [12, 22]],
    ['feed', 'Zuführarme am Schutzpfosten', 41, 28, 90, [0, 0], [26, 29], [8, 17]],
    ['transfer', 'Versetzte Übergabearme', 38, 30, 90, [2, 0], [25, 30], [6, 13]],
    ['grip', 'Greifer im engen Schließraum', 34, 31, 90, [4, 4], [26, 27], [5, 9]],
  ];
  return cases.map(([id, label, spread, height, turn, witness, [dx, dy], target], index) => {
    const arms = sides.map((sign, i) => {
      const x = offset + sign * (spread + (index === 2 && i === 1 ? 2 : 0));
      const y = height - (index === 2 && i === 1 ? 2 : 0);
      const endX = target.map(t => offset + sign * t).sort((a,b) => a - b);
      const endY = index === 0 ? [1, 13] : index === 3 ? [1, 7] : [-5, 7];
      return { x, y, endX, endY, angle: sign * turn, pivotX: range(x, 6), pivotY: [-5, 5] };
    });
    const posts = arms.map(({ x }, i) => [x - sides[i] * dx, witness[i] + dy]);
    if (index >= 2) posts.push([offset, 16]);
    if (index === 3) posts.push([offset - 10, -5], [offset + 10, -5]);
    const setup = [box('Grundplatte', [130, 100, 4], [offset, 15, 2]),
      ...posts.map(([x, y], i) => box('Pfosten ' + (i + 1), [4, 4, 10], [x, y, 9]))];
    const specs = arms.map(({ x, y, angle, pivotX, pivotY, endX, endY }, i) =>
      names[i] + ': Drehpunkt frei in X[' + pivotX + '] Y[' + pivotY + '], Werkzeugauge startet bei (' + x + ',' + y +
      '), Endwinkel ' + angle + '°, Ziel für die Augenmitte X[' + endX + '] Y[' + endY + '].');
    const hint = brief === 'precise' ? ' Nutze z. B. je Arm einen Rohling, zwei negative Zylinder und einen Gruppenalias für joint/create.' :
      brief === 'user' ? ' Wähle die Drehpunkte und Außenkonturen selbst.' : '';
    const prompt = 'Konstruiere „' + label + '“ in mm. Erhalte Grundplatte und alle festen Pfosten unverändert. ' +
      'Ergänze genau zwei sichtbare Schwenkarme, je ein zusammenhängender nativer CAD-Körper mit 1200 bis 3000 mm³. ' +
      'Beide in derselben Ebene Z=6 bis 12, beide Z-Grenzen erreichen. Pro Arm Durchgangsbohrungen Ø6 parallel Z am Drehpunkt und am Werkzeugauge, umlaufend mindestens 1 mm Wand. ' +
      'Je ein unabhängiges natives Drehgelenk an der Grundplatte um +Z, exakte Grenzen zwischen 0 und Endwinkel, in Nullstellung speichern. ' +
      specs.join(' ') + ' Über den gesamten Weg mindestens 1 mm Abstand zwischen den Armen sowie zu jedem Pfosten. ' +
      'Beide drehen gleichzeitig mit gleichem prozentualem Fortschritt.' +
      (index >= 2 ? ' Zusätzlich beide Reihenfolgen prüfen lassen, bei denen erst ein Arm ganz schließt und dann der andere.' : '') +
      ' Lager und Antriebe nicht modellieren.' + hint;
    return { id: 'planar-' + id, category: 'Ebene Mechanismen', label, prompt, seed, brief, check: 'engineering',
      seconds: 360, requests: 5, planar: { arms, setup, witness, sequential: index >= 2 } };
  });
}

// The witness only drives the local reference preview. Evaluation uses the
// candidate's actual world frames, not its names, IDs or construction history.
export function planarCommands({ arms, witness }, baseId, pivots = witness) {
  return arms.flatMap(({ x, y, angle }, i) => {
    const pivotY = pivots[i], as = 'arm' + i;
    const tools = [pivotY, y].map((cy, k) => ({ op: 'create', type: 'cylinder', size: [6, 6, 8],
      pos: [x, cy, 9], solid: false, as: as + 'cut' + k }));
    return [{ ...box(names[i], [10, y - pivotY + 10, 6], [x, (y + pivotY) / 2, 9]), as: as + 'stock' }, ...tools,
      { op: 'group', name: names[i], as, targets: ['$' + as + 'stock', ...tools.map(t => '$' + t.as)] },
      { op: 'joint', action: 'create', joint: { id: 'turn' + i, parentId: baseId, childId: '$' + as,
        kind: 'revolute', origin: [x, pivotY, 9], axis: [0, 0, 1], limits: { min: Math.min(0, angle), max: Math.max(0, angle) } } }];
  });
}

function rotation([x, y], angle) {
  return new Matrix4().makeTranslation(x, y, 0).multiply(new Matrix4().makeRotationZ(angle * rad))
    .multiply(new Matrix4().makeTranslation(-x, -y, 0));
}

// Bound the distance loss between samples by the sum of the swept arc lengths.
// A narrow gap triggers subdivision. Exhaustion is inconclusive, never a pass.
export async function sweptGap(distanceAt, travel, signal, maxSamples = 192) {
  let smallest = Infinity, at, samples = 0, lowerBound = Infinity;
  const visit = async (lo, hi, depth) => {
    signal.throwIfAborted();
    const t = (lo + hi) / 2;
    const distance = await distanceAt(t);
    if (!Number.isFinite(distance)) throw Error('Kein nativer Abstand verfügbar.');
    samples++;
    if (distance < smallest) { smallest = distance; at = t; }
    if (distance < 0.99) return 'collision';
    const bound = distance - travel * (hi - lo) / 2;
    if (bound >= 0.99) { lowerBound = Math.min(lowerBound, bound); return 'clear'; }
    if (depth >= 12 || samples >= maxSamples) return 'unresolved';
    const first = await visit(lo, t, depth + 1);
    return first === 'clear' ? visit(t, hi, depth + 1) : first;
  };
  const status = await visit(0, 1, 0);
  return { status, smallest, at, samples, ...(status === 'clear' ? { lowerBound } : {}) };
}

export async function verifyPlanar(cad, task, original, checks, signal, verifyProbe) {
  const add = (label, passed, actual) => checks.push({ label, passed: !!passed, actual });
  const { arms, sequential } = task;
  const project = cad.snapshot(), scene = await cad.describe();
  const body = id => project.nodes.find(n => n.id === id);
  const root = id => scene.objects.find(o => o.id === id && !o.target.path.length);
  const [base, ...posts] = original;
  const fixed = new Set(original.map(n => n.id));
  const moving = project.nodes.filter(n => !fixed.has(n.id));
  const joints = project.joints?.joints ?? [];
  add('Grundplatte und alle Pfosten unverändert', original.every(n =>
    JSON.stringify(body(n.id)) === JSON.stringify(n) && !root(n.id)?.hidden));
  add('Zwei getrennte sichtbare native Arme', moving.length === 2 && moving.every(n =>
    n.kind === 'cad' && n.solid && !n.suppressed && n.stats.solids === 1 && root(n.id)?.worldBounds && !root(n.id).hidden));
  add('Zwei unabhängige Drehgelenke an der Platte in Nullstellung', joints.length === 2 &&
    !project.joints?.drives?.length && !cadJointProblems(project).length && moving.every(n =>
      joints.some(j => j.parentId === base.id && j.childId === n.id && j.kind === 'revolute' && Math.abs(j.value) < 1e-8)));
  if (checks.some(c => !c.passed)) return;
  const links = joints.map(j => {
    const frame = new Matrix4().fromArray(base.transform).multiply(new Matrix4().fromArray(j.parentFrame)).elements;
    return { j, pivot: frame.slice(12, 14), axis: frame.slice(8, 11), node: body(j.childId) };
  }).sort((a,b) => a.pivot[0] - b.pivot[0]);
  const motion = compileCadJointMotion(project);
  const values = fractions => links.map(({ j }, i) => ({ jointId: j.id, value: arms[i].angle * fractions[i] }));
  for (const [i, { j, pivot, axis, node }] of links.entries()) {
    const spec = arms[i], label = names[i] + ' · ', part = root(node.id);
    const { min, max } = part.worldBounds;
    const [x, y] = pivot;
    add(label + 'Drehpunkt im Einbaubereich', inside(x, spec.pivotX) && inside(y, spec.pivotY), pivot);
    add(label + 'Achse und Anschläge', Math.hypot(axis[0], axis[1], axis[2] - 1) < 1e-8 &&
      j.limits?.min === Math.min(0, spec.angle) && j.limits?.max === Math.max(0, spec.angle), j.limits);
    add(label + 'Gleiche Bewegungsebene und Materialvolumen', near(min[2], 6) && near(max[2], 12) &&
      inside(part.volume, [1200, 3000]), { z: [min[2], max[2]], volume: part.volume });
    const target = new Vector3(spec.x, spec.y, 9).applyMatrix4(rotation(pivot, spec.angle));
    add(label + 'Werkzeugauge im Zielfenster', inside(target.x, spec.endX) && inside(target.y, spec.endY), [target.x, target.y]);
    links[i].radius = Math.hypot(Math.max(Math.abs(min[0]-x), Math.abs(max[0]-x)), Math.max(Math.abs(min[1]-y), Math.abs(max[1]-y)));
    for (const [u,v] of [pivot,[spec.x,spec.y]]) {
      signal.throwIfAborted();
      await verifyProbe(cad, node.id, { kind:'bore', from:[u,v,6], to:[u,v,12], diameter:6, minWall:1 }, checks, label);
    }
  }
  if (checks.some(c => !c.passed && c.label.includes('Achse und Anschläge'))) return;
  for (const fractions of [[0,0],[1,0],[0,1],[0.37,0.64],[1,1]]) {
    const pose = motion.preview(values(fractions));
    add('Unabhängige Bewegung · Stellung ' + fractions.join(' / '), links.every(({ pivot, node }, i) => {
      const expected = rotation(pivot, arms[i].angle * fractions[i]).multiply(new Matrix4().fromArray(node.transform));
      const actual = pose.placements.find(p => p.rootId === node.id)?.transform ?? node.transform;
      return expected.elements.every((v,k) => near(v, actual[k]));
    }));
  }
  async function sweep(label, leftId, rightId, start, delta) {
    const travel = links.reduce((sum, link, i) => sum + link.radius * Math.abs(arms[i].angle * delta[i]) * rad, 0);
    const gap = await sweptGap(async t => {
      const result = await cad.checkJointCollision({ leftId, rightId, minimumDistance: 1,
        values: values(start.map((f,i) => f + delta[i] * t)) }, { record:false, signal });
      return result.intersects ? 0 : result.distance;
    }, travel, signal);
    add('Abstand · ' + label, gap.status === 'clear', gap.status === 'unresolved' ? { ...gap, kind:'unevaluable' } : gap);
  }
  for (const [i, link] of links.entries()) for (const post of posts)
    await sweep(names[i] + ' zu ' + post.name, link.node.id, post.id, [0,0], i ? [0,1] : [1,0]);
  const ids = links.map(link => link.node.id);
  await sweep('Arme synchron', ...ids, [0,0], [1,1]);
  if (sequential) for (const [i, delta] of [[1,0],[0,1]].entries()) {
    await sweep(names[i] + ' zuerst', ...ids, [0,0], delta);
    await sweep(names[i] + ' zuletzt', ...ids, delta.map(v => 1-v), delta);
  }
}

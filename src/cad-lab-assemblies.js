import { cadJointProblems, compileCadJointMotion } from './cad-joints-data.js';

const near = (x, y) => Math.abs(x - y) <= 0.01;
const bore = (x, y, d) => [x, y, d];

// Each row describes functional interfaces in the zero pose. Stock dimensions
// are private to the reference solution. No feature or name matching is used.
function assembly(id, label, kinds, n, brief) {
  const pitch = 30 + n;
  const h = 6;
  const points = [[0, 0], [pitch, 0], [pitch, 24 + n], [2 * pitch, 24 + n]];
  const axes = [...kinds].map((k, i) => ({
    kind: k === 'R' ? 'revolute' : 'prismatic',
    axis: k === 'R' ? [0, 0, 1] : k === 'X' ? [1, 0, 0] : [0, 1, 0],
    origin: [...points[i], 8 * i + h],
    min: k === 'R' ? -60 - i * 10 : -10 - n, max: k === 'R' ? 100 - i * 15 + n : 16 + n,
  }));
  const parts = [{ holes: [bore(-16, -10, 4), bore(16, 10, 4), bore(0, 0, 8)], stock: [44, 32, 0, 0] }];
  for (let i = 0; i < axes.length; i++) {
    const [x, y] = points[i], [u, v] = points[i + 1];
    const holes = [bore(x, y, 8), bore(u, v, i === axes.length - 1 ? 10 : 8)];
    if (i || kinds.length === 3) holes.push(bore((x + u) / 2, (y + v) / 2, 6));
    parts.push({ holes, stock: [Math.abs(u - x) + 18, Math.abs(v - y) + 18, (x + u) / 2, (y + v) / 2] });
  }
  for (const [i, part] of parts.entries()) {
    const [w, depth, x, y] = part.stock;
    part.z = i * 8;
    part.bounds = [x - w / 2 - 2, x + w / 2 + 2, y - depth / 2 - 2, y + depth / 2 + 2];
    const volume = h * (w * depth - part.holes.reduce((s, [, , d]) => s + Math.PI * d * d / 4, 0));
    part.volume = [Math.ceil(volume * 0.68), Math.floor(volume * 1.03)];
  }
  const specs = parts.map(({ z, bounds: [l, r, b, t], holes, volume }, i) =>
    'Teil ' + i + ' in X[' + l + ',' + r + '] Y[' + b + ',' + t + '] Z[' + z + ',' + (z + h) +
    '], Volumen ' + volume.join('–') + ' mm³, Durchgangsbohrungen ' +
    holes.map(([x, y, d]) => 'Ø' + d + ' bei (' + x + ',' + y + ')').join(', ') + '.');
  const links = axes.map(({ kind, min, max }, i) => 'Teil ' + i + ' führt Teil ' + (i + 1) + ' per ' +
    (kind === 'revolute' ? 'Drehung um +Z durch die gemeinsame Ø8-Bohrung' : 'Schub entlang +' + kinds[i]) +
    ' von ' + min + ' bis ' + max + (kind === 'revolute' ? '°.' : ' mm.'));
  const hint = brief === 'precise' ? ' Verwende z. B. gruppierte Rohlinge mit negativen Zylindern und deren Gruppenalias für joint/create.' :
    brief === 'user' ? ' Wähle Kontur, Maße und Herstellungsweg selbst.' : '';
  const prompt = 'Entwirf aus leerer Szene die Baugruppe „' + label + '“ in mm. Genau ' + parts.length +
    ' sichtbare, getrennte native CAD-Teile mit je einem zusammenhängenden Volumenkörper. Teil 0 bleibt stehen. ' +
    'Alle Angaben in Nullstellung, beide Z-Grenzen je Teil erreichen. Bohrungen parallel Z mit mindestens 2 mm umlaufender Wand. ' +
    specs.join(' ') + ' Verbinde ausschließlich über folgende native Gelenke in einer Kette, in Nullstellung speichern. ' +
    links.join(' ') + ' Folgeachsen bewegen sich mit ihrem Elternteil. Bei jeder Bewegung mindestens 2 mm Abstand zwischen allen Teilen. ' +
    'Antrieb, Schrauben und Lager bleiben außerhalb des Modells.' + hint;
  return { id: 'assembly-' + id, label, prompt, assembly: { axes, parts, h }, category: 'Freie Baugruppen',
    check: 'engineering', seconds: 300, requests: 5 };
}

export function assemblyTasks(seed, brief) {
  const n = seed % 5;
  return [['xy', 'XY-Messtisch', 'XY'], ['radial', 'Schwenkbarer Radialvorschub', 'RX'],
    ['elbow', 'Gelenkausleger mit Werkzeugauge', 'RR'], ['picker', 'Dreiachsiger Greiferträger', 'RRY']]
    .map(args => ({ ...assembly(...args, n, brief), seed, brief }));
}

export function assemblyCommands({ parts, axes, h }) {
  const commands = [];
  for (const [i, { z, holes, stock: [w, d, x, y] }] of parts.entries()) {
    const as = 'plate' + i, mid = z + h / 2;
    const tools = holes.map(([a, b, diameter], j) => ({ op: 'create', as: 'cut' + i + '_' + j,
      type: 'cylinder', size: [diameter, diameter, h + 2], pos: [a, b, mid], solid: false }));
    commands.push({ op: 'create', as, type: 'box', size: [w, d, h], pos: [x, y, mid], solid: true },
      ...tools, { op: 'group', targets: ['$' + as, ...tools.map(t => '$' + t.as)], as: 'part' + i, name: 'Teil ' + i });
  }
  return commands.concat(axes.map(({ kind, axis, origin, min, max }, i) => ({
    op: 'joint', action: 'create', joint: { id: 'j' + i, kind, axis, origin, limits: { min, max },
      parentId: '$part' + i, childId: '$part' + (i + 1) },
  })));
}

export async function verifyAssembly(cad, { parts, axes, h }, checks, signal, expectedPlacements, verifyProbe) {
  const project = cad.snapshot();
  const scene = await cad.describe();
  const roots = scene.objects.filter(o => !o.target.path.length).sort((a, b) => a.worldBounds?.min[2] - b.worldBounds?.min[2]);
  const nodes = roots.map(root => project.nodes.find(node => node.id === root.id));
  const add = (label, passed, actual) => checks.push({ label, passed: !!passed, actual });
  add('Getrennte sichtbare native Materialkörper', project.nodes.length === parts.length && roots.length === parts.length &&
    nodes.every((node, i) => node?.kind === 'cad' && node.solid && !node.suppressed && !roots[i].hidden &&
      node.stats.solids === 1 && roots[i].worldBounds), nodes.length);
  if (!checks.at(-1).passed) return;
  for (const [i, { bounds: [l, r, b, t], volume, z, holes }] of parts.entries()) {
    const root = roots[i], { min, max } = root.worldBounds;
    const label = 'Teil ' + i + ' · ';
    add(label + 'Bauraum und Anschlusshöhen', min[0] >= l - 0.01 && max[0] <= r + 0.01 && min[1] >= b - 0.01 &&
      max[1] <= t + 0.01 && near(min[2], z) && near(max[2], z + h), root.worldBounds);
    add(label + 'Materialvolumen', root.volume >= volume[0] && root.volume <= volume[1], root.volume);
    for (const [x, y, diameter] of holes) {
      signal.throwIfAborted();
      await verifyProbe(cad, root.id, { kind: 'bore', from: [x, y, z], to: [x, y, z + h], diameter, minWall: 2 }, checks, label);
    }
  }
  const joints = project.joints?.joints ?? [];
  const links = axes.map((axis, i) => joints.find(j => j.parentId === nodes[i].id && j.childId === nodes[i + 1].id && j.kind === axis.kind));
  add('Gelenkkette, Nullstellung und Anschläge', joints.length === axes.length && !cadJointProblems(project).length &&
    links.every((j, i) => j && near(j.value, 0) && near(j.limits?.min, axes[i].min) && near(j.limits?.max, axes[i].max)));
  if (!checks.at(-1).passed) return;
  const motion = compileCadJointMotion(project);
  const corners = Array.from({ length: 2 ** axes.length }, (_, mask) => axes.map((a, i) => mask & (1 << i) ? a.max : a.min));
  const intermediate = [0.27, 0.63].map(f => axes.map((a, i) => a.min + (a.max - a.min) * (i % 2 ? 1 - f : f)));
  for (const positions of [axes.map(() => 0), ...corners, ...intermediate]) {
    signal.throwIfAborted();
    const values = links.map((j, i) => ({ jointId: j.id, value: positions[i] }));
    const expected = expectedPlacements(nodes, axes, positions);
    const pose = motion.preview(values);
    const label = 'Stellung ' + positions.map(v => +v.toFixed(2)).join(' / ');
    add(label + ' · Lage und Orientierung', nodes.every((node, i) => {
      const actual = pose.placements.find(p => p.rootId === node.id)?.transform ?? node.transform;
      return expected[i].every((v, k) => near(actual[k], v));
    }));
    let minimum = Infinity;
    let passed = true;
    for (const [i, left] of nodes.entries()) for (const right of nodes.slice(i + 1)) {
      const result = await cad.checkJointCollision({ leftId: left.id, rightId: right.id, values, minimumDistance: 1.99 },
        { record: false, signal });
      minimum = Math.min(minimum, result.distance);
      passed &&= result.passed;
    }
    add(label + ' · Mindestabstand aller Paare', passed && minimum >= 1.99, minimum);
  }
}

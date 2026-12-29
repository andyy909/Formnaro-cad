import { planarCommands, verifyPlanar } from './cad-lab-planar.js';
import { assemblyCommands, verifyAssembly } from './cad-lab-assemblies.js';
import { Matrix4 } from 'three';
import { cadJointProblems, compileCadJointMotion } from './cad-joints-data.js';
import { checkedRequest } from './cad-lab-fixture.js';
import { showLabProject, showLabProposal } from './cad-lab-preview-assets.js';

const batch = (commands) => ({ kind: 'batch', commands });
const near = (a, b) => Number.isFinite(a) && Math.abs(a - b) <= 0.01;
const equal = (a, b) => a?.length === b.length && a.every((v, i) => near(v, b[i]));
const box = (as, size, pos, solid = true) => ({ op: 'create', type: 'box', as, size, pos, solid });
const round = (as, d, h, pos, solid = false) => ({ op: 'create', type: 'cylinder', as, size: [d, d, h], pos, solid });
const group = (commands) => [...commands, { op: 'group', targets: commands.map(c => '$' + c.as), name: 'Entwurf' }];

function mechanisms(n) {
  const x = { kind: 'prismatic', axis: [1, 0, 0], origin: [0, 0, 8], min: -10, max: 22 + n, value: 12 + n };
  const y = { kind: 'prismatic', axis: [0, 1, 0], origin: [24, 0, 18], min: -12 - n, max: 16, value: -7 - n };
  const turn = { kind: 'revolute', axis: [0, 0, 1], origin: [0, 0, 8], min: -30, max: 90 + n, value: 35 + n };
  const elbow = { ...turn, origin: [24, 0, 18], min: -80 - n, max: 45, value: -50 - n };
  return [
    ['feed', 'Linearvorschub', [x]],
    ['swing', 'Schwenkarm', [turn]],
    ['cross', 'Kreuztisch', [x, y]],
    ['index', 'Schlitten mit Drehausleger', [x, elbow]],
    ['radial', 'Radialschlitten', [turn, { ...x, origin: y.origin }]],
    ['arm', 'Zweigliedriger Roboterarm', [turn, elbow]],
  ];
}

function mechanismPrompt(axes, brief) {
  const names = ['Sockel', 'Arm', 'Werkzeug'];
  const requirements = axes.map(({ kind, axis, origin, min, max, value }, i) => {
    const unit = kind === 'prismatic' ? 'mm' : '°';
    const direction = kind === 'prismatic' ? 'Schub entlang +' + (axis[0] ? 'X' : 'Y') :
      'Drehung um +Z durch (' + origin.join(',') + ')';
    return names[i] + ' führt ' + names[i + 1] + ' · ' + direction + ', Bereich ' + min + ' bis ' + max + unit +
      ', Arbeitswert ' + value + unit + '.';
  });
  const hint = brief === 'precise' ? ' Lege zuerst die Gelenke in Nullstellung an und bewege sie dann gemeinsam per joint/move.' :
    brief === 'user' ? ' Der Aufbau soll anschließend über die Gelenke verstellbar bleiben.' : '';
  return 'Verbinde die vorhandenen Teile mit nativen Gelenken und speichere die Arbeitsstellung. ' +
    'Erhalte die Geometrie und den festen Sockel. Ausgangslage = Null. Achsen und Bezugspunkte gelten in dieser Lage, ' +
    'die zweite Achse folgt der ersten, soweit vorhanden. ' + requirements.join(' ') + hint;
}

function mechanismCommands(cad, axes) {
  const nodes = cad.snapshot().nodes;
  const joints = axes.map(({ kind, axis, origin, min, max }, i) => ({
    id: 'axis-' + i, parentId: nodes[i].id, childId: nodes[i + 1].id, kind, axis, origin, limits: { min, max },
  }));
  return [
    ...joints.map(joint => ({ op: 'joint', action: 'create', joint })),
    { op: 'joint', action: 'move', values: joints.map((j, i) => ({ jointId: j.id, value: axes[i].value })) },
  ];
}

// Independent forward kinematics from the original world datums. Each joint
// contributes in its parent's frame, including the offset of the second pivot.
function expectedPlacements(nodes, axes, values) {
  const chain = new Matrix4();
  return nodes.map((node, i) => {
    if (i) {
      const { kind, axis, origin } = axes[i - 1];
      const v = values[i - 1];
      if (kind === 'prismatic') chain.multiply(new Matrix4().makeTranslation(...axis.map(a => a * v)));
      else {
        const [x, y, z] = origin;
        chain.multiply(new Matrix4().makeTranslation(x, y, z))
          .multiply(new Matrix4().makeRotationZ(v * Math.PI / 180))
          .multiply(new Matrix4().makeTranslation(-x, -y, -z));
      }
    }
    return chain.clone().multiply(new Matrix4().fromArray(node.transform)).toArray();
  });
}

async function verifyMotion(cad, original, axes, checks, signal) {
  const project = cad.snapshot();
  const bodies = original.map(n => project.nodes.find(item => item.id === n.id));
  const intact = project.nodes.length === original.length && bodies.every((body, i) =>
    body?.kind === 'cad' && body.solid && body.stats.solids === 1 && near(body.stats.volume, original[i].stats.volume) &&
    JSON.stringify(body.brep) === JSON.stringify(original[i].brep));
  checks.push({ label: 'Ausgangsteile und Geometrie erhalten', passed: intact });
  if (!intact) return;
  const joints = project.joints?.joints ?? [];
  const links = axes.map((axis, i) => joints.find(j => j.parentId === bodies[i].id &&
    j.childId === bodies[i + 1].id && j.kind === axis.kind));
  const valid = joints.length === axes.length && links.every((j, i) =>
    j && j.limits.min === axes[i].min && j.limits.max === axes[i].max) && !cadJointProblems(project).length;
  checks.push({ label: 'Gelenkkette mit gültigen Bezügen und Anschlägen', passed: valid });
  if (!valid) return;
  const target = expectedPlacements(original, axes, axes.map(a => a.value));
  checks.push({ label: 'Gespeicherte Arbeitsstellung aller Teile', passed: links.every((j, i) =>
    near(j.value, axes[i].value)) && bodies.every((node, i) => equal(node.transform, target[i])) });
  const motion = compileCadJointMotion(project);
  for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
    signal.throwIfAborted();
    const positions = axes.map(({ min, max }, i) => min + (max - min) * (i ? 1 - fraction : fraction));
    const values = links.map((joint, i) => ({ jointId: joint.id, value: positions[i] }));
    const expected = expectedPlacements(original, axes, positions);
    const pose = motion.preview(values);
    const label = 'Stellung ' + positions.join(' / ');
    checks.push({ label: label + ' · Lage und Orientierung', passed: bodies.every((body, i) => {
      const moved = pose.placements.find(p => p.rootId === body.id);
      return equal(moved?.transform ?? body.transform, expected[i]);
    }) });
    for (const joint of links) {
      const result = await cad.checkJointCollision({
        leftId: joint.parentId, rightId: joint.childId, values, minimumDistance: 1.99,
      }, { record: false, signal });
      checks.push({ label: label + ' · 2 mm Spiel an ' + joint.id, passed: result.passed, actual: result.distance });
    }
  }
}

// Only installation interfaces and a material budget are prescribed. Each
// reference is one feasible design, never the expected feature tree or volume.
function designs(n) {
  const pitch = 22 + n;
  const h = 6 + n;
  const holes = (xs, ys, diameter, height = h) => xs.flatMap(x => ys.map(y => ({
    kind: 'bore', from: [x, y, 0], to: [x, y, height], diameter, minWall: 1,
  })));
  const pair = [-pitch, pitch];
  const mounts = holes(pair, [0], 5);
  const corners = holes(pair, [-12, 12], 4);
  const centre = holes([0], [0], 14);
  const opening = (diameter, bottom, top) => ({ kind: 'clearance', diameter, from: [0, 0, bottom], to: [0, 0, top] });
  const cross = (diameter, z) => ({ kind: 'clearance', diameter, from: [0, -25, z], to: [0, 25, z] });
  const plate = (width, depth, height) => box('blank', [width, depth, height], [0, 0, height / 2]);
  return [
    {
      id: 'flange', label: 'Motorflansch', size: [64, 40, h], volume: [950 * h, 2100 * h],
      goal: 'Befestige einen Motor über vier Schrauben und lasse Platz für seine zentrische Welle.',
      probes: [...corners, ...centre], blank: plate(60, 36, h),
    },
    {
      id: 'link', label: 'Leichtbau-Koppel', size: [68, 24, h], volume: [500 * h, 900 * h],
      goal: 'Verbinde zwei Bolzen mit möglichst wenig Material. Die Außenkontur ist frei.',
      probes: holes(pair, [0], 8), blank: plate(62, 16, h),
    },
    {
      id: 'socket', label: 'Aufnahme mit Sackloch', size: [40, 40, 20 + n], volume: [6000, 17000],
      goal: 'Nimm einen Passstift mit geschlossenem Boden auf. Die zentrische Bohrung öffnet sich nach oben.',
      probes: [{ kind: 'bore', from: [0, 0, 20 + n], to: [0, 0, 5], diameter: 12, minWall: 3, minBottom: 3 }],
      blank: round('blank', 30, 20 + n, [0, 0, 10 + n / 2], true),
    },
    {
      id: 'bridge', label: 'Kabelbrücke', size: [68, 24, 24 + n], volume: [8000, 22500],
      goal: 'Überspanne ein in Y durchlaufendes Kabel zwischen zwei Befestigungspunkten.',
      probes: [...holes(pair, [0], 5, 24 + n), cross(14, 8)],
      blank: plate(62, 18, 24 + n), cuts: [box('gap', [26, 28, 19], [0, 0, 8.5], false)],
    },
    {
      id: 'spacer', label: 'Distanzhülse', size: [32, 32, 22 + n], volume: [200 * (22 + n), 400 * (22 + n)],
      goal: 'Halte zwei Platten mit einer leichten, zentral verschraubten Distanzhülse auf Abstand.',
      probes: holes([0], [0], 10, 22 + n).map(probe => ({ ...probe, minWall: 3 })),
      blank: round('blank', 22, 22 + n, [0, 0, 11 + n / 2], true),
    },
    {
      id: 'adapter', label: 'Adapter mit Werkzeugzugang', size: [68, 32, h], volume: [750 * h, 1550 * h],
      goal: 'Verschraube den Adapter an zwei Stellen. Halte den zentralen senkrechten Werkzeugzugang frei.',
      probes: [...mounts, opening(22, 0, h)], blank: plate(62, 28, h),
      cuts: [box('window', [24, 24, h + 2], [0, 0, h / 2], false)],
    },
  ];
}

function designPrompt({ goal, size, volume, probes }, brief) {
  const interfaces = probes.map(({ kind, from, to, diameter, minWall, minBottom }) => {
    const path = 'Ø' + diameter + ' von (' + from.join(',') + ') bis (' + to.join(',') + ')';
    if (kind === 'clearance') return 'Freiraum mindestens ' + path;
    return 'Rundbohrung ' + path + ', umlaufende Wand ≥ ' + minWall + (minBottom ? ', Boden ≥ ' + minBottom : '');
  });
  const hint = brief === 'precise' ? ' Nutze z. B. einen Rohling und gruppiere ihn mit den negativen Werkzeugen.' :
    brief === 'user' ? ' Wähle die übrigen Maße und die Kontur selbst.' : '';
  return goal + ' Konstruiere genau einen zusammenhängenden nativen CAD-Materialkörper in mm. ' +
    'Bauraum X=±' + size[0] / 2 + ', Y=±' + size[1] / 2 + ', Z von 0 bis ' + size[2] +
    ' (beide Z-Grenzen erreichen). Materialvolumen ' + volume.join(' bis ') + ' mm³. ' +
    interfaces.join('. ') + '.' + hint;
}

function designCommands({ blank, cuts = [], probes }) {
  const tools = probes.filter(p => p.kind === 'bore').map(({ from, to, diameter, minBottom }, i) => {
    const low = Math.min(from[2], to[2]) - (minBottom ? 0 : 1);
    const high = Math.max(from[2], to[2]) + 1;
    return round('hole' + i, diameter, high - low, [from[0], from[1], (low + high) / 2]);
  });
  return group([blank, ...cuts, ...tools]);
}

async function verifyDesign(cad, { size, volume, probes }, checks, signal) {
  const [node, ...others] = cad.snapshot().nodes;
  const single = node?.kind === 'cad' && node.solid && node.stats.solids === 1 && !others.length;
  checks.push({ label: 'Ein zusammenhängender nativer Materialkörper', passed: !!single });
  if (!single) return;
  const scene = await cad.describe();
  const part = scene.objects.find(o => o.id === node.id && !o.target.path.length);
  const bounds = part?.worldBounds;
  checks.push({ label: 'Bauraum und Anschlusshöhen eingehalten', passed: !!bounds && !part.hidden &&
    near(bounds.min[2], 0) && near(bounds.max[2], size[2]) &&
    [0, 1].every(i => bounds.min[i] >= -size[i] / 2 - 0.01 && bounds.max[i] <= size[i] / 2 + 0.01), actual: bounds });
  checks.push({ label: 'Materialvolumen im zulässigen Bereich', passed: part?.volume >= volume[0] && part?.volume <= volume[1],
    actual: part?.volume });
  if (!checks.at(-2).passed) return;
  for (const probe of probes) {
    signal.throwIfAborted();
    await verifyProbe(cad, node.id, probe, checks);
  }
}

async function verifyProbe(cad, target, probe, checks, prefix = '') {
  const label = prefix + (probe.kind === 'bore' ? 'Bohrung und Wand' : 'Freiraum') + ' Ø' + probe.diameter +
    ' bei (' + probe.from.join(',') + ')';
  try {
    await cad.query('aiResultChecks', { checks: [{ target, ...probe }] });
    checks.push({ label, passed: true });
  } catch (error) {
    if (error.code !== 'AI_RESULT_MISMATCH') throw error;
    checks.push({ label, passed: false, actual: error.feedback?.actual });
  }
}

export function engineeringTasks(seed = 1, brief = 'user') {
  const n = Math.abs(Math.trunc(Number(seed) || 1)) % 5;
  const common = { seed, brief, check: 'engineering', seconds: 180, requests: 1 };
  return [
    ...mechanisms(n).map(([id, label, axes]) => ({
      ...common, id: 'motion-' + id, label, category: 'Mechanik', axes, prompt: mechanismPrompt(axes, brief),
    })),
    ...designs(n).map(design => ({
      ...common, id: 'free-' + design.id, label: design.label, category: 'Freie Konstruktion',
      prompt: designPrompt(design, brief), design,
    })),
  ];
}

export async function runEngineering(task, runtime) {
  const { signal } = runtime;
  signal.throwIfAborted();
  const cad = runtime.createController();
  const cancel = () => cad.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  const checks = [];
  const input = { prompts: [task.prompt] };
  try {
    if (task.planar) {
      await cad.execute(batch(task.planar.setup));
      await showLabProject(runtime, cad, { role: 'start' });
    } else if (task.axes) {
      const setup = [box('base', [120, 100, 4], [0, 0, 2]), box('arm', [36, 16, 8], [12, 0, 10]),
        box('tool', [24, 10, 8], [30, 0, 20])].slice(0, task.axes.length + 1);
      await cad.execute(batch(setup.map((cmd, i) => ({ ...cmd, name: ['Sockel', 'Arm', 'Werkzeug'][i] }))));
      await showLabProject(runtime, cad, { role: 'start' });
    }
    const original = cad.snapshot().nodes;
    const baseline = cad.serialize();
    const undo = cad.state().undo;
    const reference = () => task.planar ? planarCommands(task.planar, original[0].id) : task.assembly ? assemblyCommands(task.assembly) : task.axes ? mechanismCommands(cad, task.axes) : designCommands(task.design);
    await showLabProposal(runtime, cad, () => cad.preview(batch(reference())));
    if (runtime.previewOnly) return { checks, input };
    signal.throwIfAborted();
    if (!(await checkedRequest(cad, runtime, task.prompt, reference, checks))) return { checks, input };
    await showLabProject(runtime, cad, { role: 'result' });
    if (task.planar) await verifyPlanar(cad, task.planar, original, checks, signal, verifyProbe);
    else if (task.assembly) await verifyAssembly(cad, task.assembly, checks, signal, expectedPlacements, verifyProbe);
    else if (task.axes) await verifyMotion(cad, original, task.axes, checks, signal);
    else await verifyDesign(cad, task.design, checks, signal);
    while (cad.state().undo > undo) cad.undo();
    const restored = cad.serialize() === baseline;
    checks.push({ label: 'Undo stellt den Ausgangszustand wieder her', passed: restored });
    runtime.benchmark?.recordProgramCheck('Undo stellt den Ausgangszustand wieder her', restored);
    return { checks, input };
  } finally {
    signal.removeEventListener('abort', cancel);
    cad.dispose();
  }
}

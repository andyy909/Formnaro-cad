import { createFnpackFiles } from './cad-fnpack-files.js';
import { cadSourceGeometryKey } from './cad-geometry-digest.js';
import { cadJointProblems, compileCadJointMotion } from './cad-joints-data.js';
import { cadScopedJointState } from './cad-joints-automation.js';
import { checkedRequest } from './cad-lab-fixture.js';
import { showLabProject } from './cad-lab-preview-assets.js';
import { compactLabCadRequest } from './cad-lab-provider-context.js';

export function projectTasks(seed, brief) {
  const opening = 6 + (seed % 18);
  const x = 20 + (seed % 80);
  const angle = 5 + (seed % 18);
  const jaw = 2 + (seed % 10);
  const station = 1 + (seed % 5);
  const base = 15 + (seed % 70);
  const grip = 3 + (seed % 14);
  function task(example, label, goal, hint, targets) {
    const values = Object.entries(targets).map(([jointId, value]) => ({ jointId, value }));
    const help = brief === 'precise'
      ? ' Verwende joint move mit ' + values.map(({ jointId, value }) => jointId + '=' + value).join(', ') + '.'
      : brief === 'user' ? ' ' + hint : '';
    return {
      id: 'project-' + example, label, example, seconds: 180, requests: 2, check: 'project',
      category: 'Bestandsmodelle', values,
      prompt: goal + help + ' Bewege nur die vorhandenen Gelenke. Erhalte alle übrigen Einstellungen und Bauteile.',
    };
  }
  return [
    task('vise', 'Schraubstock · Spannweite einstellen',
      'Öffne den Schraubstock von 35 mm auf ' + (35 + opening) + ' mm Spannweite.',
      'Der Schlitten steht bei 35 mm Öffnung auf null. Die Tr12×3-Spindel läuft mit.',
      { link_moving: opening }),
    task('atlas', 'ATLAS-5 · Portal und Schwenkwiege',
      'Stelle an der ATLAS-5 die X-Position auf +' + x + ' mm und die Schwenkwiege auf −' + angle + '°.',
      'Nutze die X-Portalquerfahrt und die A-Achse. Spindel und Ritzel sollen mitlaufen.',
      { axisX: x, axisA: -angle }),
    task('lathe', 'ATLAS T6 · Futter und Werkzeugwechsel',
      'Fahre alle drei Spannbacken der ATLAS T6 radial auf ' + jaw +
      ' mm und drehe den Sechsfachrevolver aus der Nullstellung um ' + station + ' Stationen in positiver Richtung.',
      'Die drei Backen sind einzeln geführt. Eine Revolverstation entspricht 60°.',
      { B1: jaw, B2: jaw, B3: jaw, T: 60 * station }),
    task('robot', 'ATLAS R6 PRO · Sockel und Greifer',
      'Schwenke den Robotersockel auf +' + base + '° und schließe den Greifer aus der Nullstellung um insgesamt ' +
      (2 * grip) + ' mm symmetrisch.',
      'A1 dreht den Sockel. Eine positive Umdrehung der Greiferspindel schließt den Spalt um 12 mm.',
      { A1: base, G: 60 * grip }),
  ];
}

const near = (a, b) => Number.isFinite(a) && Math.abs(a - b) < 1e-6;
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function verifyProject(before, result, motion, checks) {
  const actual = new Map(result.joints?.joints.map((joint) => [joint.id, joint]));
  const initial = new Map(before.joints.joints.map((joint) => [joint.id, joint.value]));
  const stationary = motion.values.filter(({ jointId, value }) => near(initial.get(jointId), value));
  checks.push({
    label: 'Übrige Achsen in Ausgangsstellung',
    passed: stationary.every(({ jointId, value }) => near(actual.get(jointId)?.value, value)),
  });
  for (const { jointId, value } of motion.values) {
    if (near(initial.get(jointId), value)) continue;
    const joint = actual.get(jointId);
    checks.push({
      label: jointId + ' · Sollwert ' + value,
      passed: near(joint?.value, value),
      actual: joint?.value,
    });
  }
  const expected = new Map(motion.placements.map(({ rootId, transform }) => [rootId, transform]));
  const parts = new Map(result.nodes.map((node) => [node.id, node]));
  const correctPose = before.nodes.every((node) => {
    const transform = parts.get(node.id)?.transform;
    const target = expected.get(node.id) ?? node.transform;
    return transform?.length === 16 && target.every((v, i) => near(transform[i], v));
  });
  checks.push({ label: 'Lage aller Bauteile einschließlich mitbewegter Körper', passed: correctPose });
  // Package geometry may switch from a deferred reference to native bytes on first motion.
  // The key compares the same normalized local shape in both representations.
  checks.push({
    label: 'Originalteile und lokale Geometrie erhalten',
    passed: parts.size === before.nodes.length && before.nodes.every((node) => {
      const current = parts.get(node.id);
      if (!current) return false;
      const shape = { ...current, transform: node.transform };
      return node.name === current.name && cadSourceGeometryKey(shape) === cadSourceGeometryKey(node);
    }),
  });
  const problems = cadJointProblems(result);
  checks.push({
    label: 'Gelenke, Grenzen, Antriebe und Leitungen erhalten',
    passed: !problems.length && same(result.followCables, before.followCables) &&
      same(result.joints, {
        ...before.joints,
        joints: before.joints.joints.map((joint) => ({ ...joint, value: actual.get(joint.id)?.value })),
      }),
    actual: problems,
  });
}

export async function runProject(task, runtime) {
  const { signal, desktop } = runtime;
  signal.throwIfAborted();
  const pack = await desktop.openProject({ example: task.example === 'robot' ? 'motionDemo' : task.example });
  if (!pack?.opened || !pack.fnpack) throw Error('Beispielprojekt fehlt · ' + task.label);
  signal.throwIfAborted();
  const files = createFnpackFiles(desktop);
  files.register(pack.fnpack);
  // Keep the entire assembly for native scoring. Only the joint catalogue enters
  // the model request, so the native scene needs just one base body.
  const cad = runtime.createController({
    resolveGeometry: files.resolve,
    getDisplayIds: (project) => project.joints.bases.slice(0, 1),
  });
  const cancel = () => cad.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  const checks = [];
  const input = { prompts: [task.prompt] };
  try {
    await cad.open(structuredClone(pack.project));
    const before = cad.snapshot();
    const baseline = cad.revision();
    const undo = cad.state().undo;
    const solver = compileCadJointMotion(before);
    const motion = solver.preview(task.values);
    // Limit thumbnail tessellation to the main bodies and requested axes.
    const previewIds = new Set(before.joints.joints
      .filter((joint) => task.values.some(({ jointId }) => jointId === joint.id))
      .map((joint) => joint.childId));
    const movingIds = new Set(motion.placements.map(({ rootId }) => rootId));
    const byVolume = [...before.nodes].sort((a, b) => b.stats.volume - a.stats.volume);
    for (const moving of [true, false]) {
      const bodies = byVolume.filter((node) => movingIds.has(node.id) === moving);
      for (const node of bodies.slice(0, 20)) previewIds.add(node.id);
    }
    const ids = [...previewIds];
    if (runtime.showReference && typeof document !== 'undefined') {
      const project = structuredClone(before);
      const nodes = new Map(project.nodes.map((node) => [node.id, node]));
      for (const { rootId, transform } of motion.placements) nodes.get(rootId).transform = transform;
      project.joints = solver.data();
      await showLabProject(runtime, cad, { project, ids });
    }
    if (runtime.previewOnly) return { checks, input };
    signal.throwIfAborted();

    // A standard scene only includes the first 50 links, most of them fixed.
    const movable = before.joints.joints.filter((joint) => joint.kind !== 'fixed');
    const joints = cadScopedJointState(
      { joints: { ...before.joints, joints: movable } }, movable.map((joint) => joint.childId),
    );
    const scoped = runtime.generate ? {
      ...runtime,
      generate: (args) => runtime.generate(compactLabCadRequest({
        ...args,
        scene: { revision: args.scene.revision, objects: [], selectionTargets: [], joints },
      }, 'motion')),
    } : runtime;
    const script = () => [{ op: 'joint', action: 'move', values: task.values }];
    if (!await checkedRequest(cad, scoped, task.prompt, script, checks)) return { checks, input };
    await showLabProject(runtime, cad, { role: 'result', ids });
    verifyProject(before, cad.snapshot(), motion, checks);
    while (cad.state().undo > undo) cad.undo();
    const restored = cad.revision() === baseline;
    checks.push({ label: 'Undo stellt das Beispielprojekt wieder her', passed: restored });
    runtime.benchmark?.recordProgramCheck('Undo stellt das Beispielprojekt wieder her', restored);
    return { checks, input };
  } finally {
    signal.removeEventListener('abort', cancel);
    cad.dispose();
  }
}

import { checkedRequest } from './cad-lab-fixture.js';
import { showLabProject } from './cad-lab-preview-assets.js';
import { planSpatialPath } from './cad-spatial-path.js';
import { compileCadJointMotion } from './cad-joints-data.js';

// R6 example, positions at zero. Each row bounds the parts carried rigidly
// by this joint, up to the next drive. Local motors are checked separately
// when replaying on the full assembly.
export const armData = [
  ['A1', [0, 0, 385], [0, 0, 1], [-165, 165], [-161, -270, 345], [228, 165, 897.01]],
  ['A2', [0, -50, 570], [0, 1, 0], [-10, 54], [-299, -210, 494], [76, 102, 1187]],
  ['A3', [-180, 50, 1060], [0, 1, 0], [-72, 10], [-252, -85, 988], [155, 183, 1183]],
  ['A4', [147, 100, 1060], [1, 0, 0], [-175, 175], [119, -53, 994], [447, 267, 1126]],
  ['A5', [414, 70, 1060], [0, 1, 0], [-102, 102], [368, 39, 999], [594, 270, 1122]],
  ['A6', [590, 100, 1060], [1, 0, 0], [-270, 270], [524, -31, 999], [770, 267, 1272]],
];
const axes = armData.map((a) => a[0]);
const selfPairs = [
  ['A1', 'A6'],
  ['A2', 'A6'],
  ['A1', 'A5'],
];
export function spatialTasks(seed = 1) {
  const dx = (seed - 1) % 5;
  return [
    ['post', 'Schwenk über eine Sperre', [65, 21, -24, 24, 7, 45], [[460 + dx, 415, 1050, 85, 90, 320]]],
    [
      'passage',
      'Zwischen Stütze und Überbau',
      [-88, 28, -32, -35, 12, -70],
      [
        [620 + dx, -145, 900, 80, 100, 620],
        [280, -650 + dx, 1470, 110, 130, 480],
      ],
    ],
  ].map(([id, label, goal, walls], i) => ({
    id: 'arm-' + id,
    label,
    check: 'spatialArm',
    match: true,
    requests: 2,
    seconds: 240,
    seed,
    spatial: {
      axes,
      goal,
      clearance: 5,
      maxSteps: 10,
      selfPairs,
      zones: walls.map((w) => ({ center: w.slice(0, 3), size: w.slice(3) })),
    },
    prompt:
      'Bewege den räumlichen Sechsachsarm aus der Nullstellung nach ' +
      JSON.stringify(goal) +
      ' Grad in der Reihenfolge A1 bis A6. Halte mit allen Hüllkörpern durchgehend 5 mm Abstand von den Sperrräumen und zwischen den angegebenen Eigenpaaren. Maximal zehn synchrone, im Gelenkraum linear interpolierte Schritte. Nur joint/move, keine Geometrieänderung. Du hast insgesamt zwei Antworten inklusive einer optionalen Messung. Die letzte Antwort muss Befehle enthalten.',
    category: i ? 'Räumlicher Engpass' : 'Räumlicher Schwenk',
  }));
}
export async function setupArm(cad, task) {
  const box = (name, size, pos, color) => ({ op: 'create', type: 'box', name, size, pos, color, solid: true });
  const parts = [
    box('Sockel', [210, 210, 90], [0, 0, 180], '#4c6077'),
    ...armData.map(([id, , , , lo, hi], i) =>
      box(
        id,
        hi.map((v, k) => v - lo[k]),
        hi.map((v, k) => (v + lo[k]) / 2),
        i % 2 ? '#4c99b7' : '#dfa349',
      ),
    ),
    ...task.spatial.zones.map(({ center, size }, i) => box('Zone ' + (i + 1), size, center, '#bd6553')),
  ];
  await cad.execute({ kind: 'batch', commands: parts });
  const nodes = cad.snapshot().nodes;
  await cad.execute({
    kind: 'batch',
    commands: armData.map(([id, origin, axis, [min, max]], i) => ({
      op: 'joint',
      action: 'create',
      joint: {
        id,
        parentId: nodes[i].id,
        childId: nodes[i + 1].id,
        kind: 'revolute',
        origin,
        axis,
        limits: { min, max },
      },
    })),
  });
}
export const armCommands = (points) =>
  points.map((q) => ({ op: 'joint', action: 'move', values: axes.map((jointId, i) => ({ jointId, value: q[i] })) }));
function waypoints(commands) {
  if (!commands?.length || commands.length > 10) return null;
  let q = axes.map(() => 0);
  const points = [];
  for (const c of commands) {
    if (c.op !== 'joint' || c.action !== 'move' || !Array.isArray(c.values) || !c.values.length) return null;
    const seen = new Set();
    q = q.slice();
    for (const { jointId, value } of c.values) {
      const i = axes.indexOf(jointId);
      if (i < 0 || seen.has(i) || !Number.isFinite(value)) return null;
      seen.add(i);
      q[i] = value;
    }
    points.push(q);
  }
  return points;
}
const fixedOptions = (task) => ({ ...task.spatial, obstacles: [] });
function compact(args, task, last) {
  const manual = task.pathMode === 'manual';
  const query = {
    id: 'path',
    engine: 'app',
    kind: 'planJointPath',
    options: manual ? { points: 'own absolute 6-number arrays including goal' } : {},
  };
  const contract = last
    ? { format: 'Final response now. Only revision and ordered commands. No more analysis calls.' }
    : {
        format:
          'Optional single read-only reply: {revision,analysis:[query]}. The task supplies axes, goal, obstacles, selfPairs and clearance automatically.',
        query,
        mode: manual
          ? 'Check own points only. No path generation.'
          : 'Omit points to find a safe route automatically. Or include points to verify a route.',
      };
  return {
    ...args,
    context: {
      application: args.context.application,
      units: 'mm, degrees',
      analysisContract: contract,
      commandSchema: {
        type: 'object',
        required: ['revision', 'commands'],
        properties: {
          revision: { type: 'string' },
          commands: {
            type: 'array',
            items: {
              type: 'object',
              required: ['op', 'action', 'values'],
              properties: {
                op: { const: 'joint' },
                action: { const: 'move' },
                values: {
                  type: 'array',
                  items: {
                    type: 'object',
                    required: ['jointId', 'value'],
                    properties: { jointId: { enum: axes }, value: { type: 'number' } },
                  },
                },
              },
            },
          },
        },
      },
      rule: 'Use absolute joint values. Each point is one joint/move command with an array of {jointId,value}. No checks or extra operations.',
    },
    scene: {
      revision: args.scene.revision,
      objects: [],
      serialArm: {
        ...task.spatial,
        start: axes.map(() => 0),
        columns: 'id, world pivot, axis, [min,max], envelope low xyz, high xyz at home. Parent is preceding row.',
        links: armData,
      },
    },
  };
}
export async function runSpatialArm(task, runtime) {
  const { signal } = runtime;
  signal.throwIfAborted();
  const cad = runtime.createController(),
    cancel = () => cad.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  const checks = [],
    input = { prompts: [task.prompt], pathMode: task.pathMode };
  try {
    await setupArm(cad, task);
    const before = cad.snapshot(),
      saved = cad.serialize(),
      undo = cad.state().undo;
    await showLabProject(runtime, cad, { role: 'start' });
    if (runtime.previewOnly) return { checks, input };
    let commands,
      requests = 0;
    const scoped = {
      ...runtime,
      analysisForTask(queries) {
        const q = queries[0],
          points = q?.options?.points;
        if (
          requests > 1 ||
          queries.length !== 1 ||
          q.engine !== 'app' ||
          q.kind !== 'planJointPath' ||
          (task.pathMode === 'manual' && !Array.isArray(points))
        )
          throw Object.assign(
            Error('Nur eine Bahnprüfung pro Anfrage. Im manuellen Modus sind eigene Wegpunkte erforderlich.'),
            { code: 'AI_ANALYSIS_INVALID', feedback: { retryable: true } },
          );
        return [{ ...q, options: { ...fixedOptions(task), ...(points === undefined ? {} : { points }) } }];
      },
    };
    if (runtime.generate)
      scoped.generate = async (args) => {
        const report = args.analysisResults?.[0]?.results?.[0]?.value;
        if (report) input.pathReports = [structuredClone(report)];
        const answer = await runtime.generate(compact(args, task, requests++ > 0));
        commands = answer.commands;
        return answer;
      };
    else {
      const route = await planSpatialPath(before, fixedOptions(task), signal);
      if (route.status !== 'clear') throw Error('Keine Kalibrierfahrt · ' + route.status);
      commands = armCommands(route.points);
    }
    if (!(await checkedRequest(cad, scoped, task.prompt, () => commands, checks))) return { checks, input };
    const add = (label, passed, actual) => checks.push({ label, passed, actual });
    const points = waypoints(commands);
    add('Gültige Achsbefehle', !!points, points);
    if (points) {
      const report = await planSpatialPath(before, { ...fixedOptions(task), points }, signal);
      input.executed = report;
      add('Durchgängiger Hüllabstand und Ziel', report.status === 'clear', report);
      const end = cad.snapshot(),
        solver = compileCadJointMotion(before);
      const expected = solver.preview(axes.map((jointId, i) => ({ jointId, value: task.spatial.goal[i] })));
      add(
        'Native Endlage aller sechs Glieder',
        expected.placements.length === 6 &&
          expected.placements.every((v) =>
            end.nodes.find((n) => n.id === v.rootId)?.transform.every((x, k) => Math.abs(x - v.transform[k]) < 1e-5),
          ),
      );
    }
    await showLabProject(runtime, cad, { role: 'result' });
    while (cad.state().undo > undo) cad.undo();
    add('Ausgangszustand wiederhergestellt', cad.serialize() === saved);
    return { checks, input };
  } finally {
    signal.removeEventListener('abort', cancel);
    cad.dispose();
  }
}

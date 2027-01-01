import { createFollowCable, evaluateFollowCable } from './cad-follow-cable.js';
import { validateFollowCables } from './cad-follow-cables.js';
import { cableError } from './cad-follow-cable-data.js';
import { compileCadJointMotion } from './cad-joints-data.js';

const point = { type: 'array', minItems: 3, maxItems: 3, items: { type: 'number' } };
const name = { type: 'string', minLength: 1, maxLength: 200 };
export const followCableSchemas = ['add', 'remove'].map((action) => ({
  type: 'object',
  additionalProperties: false,
  required: ['op', 'action', ...(action === 'add' ? ['leftId', 'rightId'] : ['id'])],
  properties: {
    op: { const: 'followCable' },
    action: { const: action },
    id: name,
    ...(action === 'add'
      ? {
          name,
          leftId: name,
          rightId: name,
          start: point,
          end: point,
          direction: point,
          diameter: { type: 'number', minimum: 0.1, maximum: 250 },
          bendRadius: { type: 'number', minimum: 0.1, maximum: 3000 },
          clearance: { type: 'number', minimum: 0, maximum: 1000 },
          reserve: { type: 'number', minimum: 0, maximum: 100000 },
          length: { type: 'number', minimum: 0.01, maximum: 100000 },
          color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' },
        }
      : {}),
  },
}));
export function inspectFollowCable(project, { values, ...options } = {}) {
  const cables = project.followCables ?? [];
  if (!Object.keys(options).length && values === undefined) return { definitions: cables };
  const existing = Object.hasOwn(options, 'id') && !Object.hasOwn(options, 'leftId');
  if (existing && Object.keys(options).length !== 1)
    cableError('Gespeicherte Leitung nur mit id und optionalen Achswerten prüfen.');
  const definition = existing ? cables.find((c) => c.id === options.id) : createFollowCable(project, options);
  if (!definition) cableError('Leitung nicht gefunden.');
  const placements = values === undefined ? [] : compileCadJointMotion(project).preview(values).placements;
  const { points, ...report } = evaluateFollowCable(project, definition, placements);
  return {
    ...report,
    pointCount: points.length,
    definition,
    scope:
      'Bogenmodell mit konstanter Länge. Hindernisse anhand von Hüllboxen, nur angefragte Stellung. Keine Schlauchdynamik.',
  };
}
// Interpolate only the requested driving joints. The joint solver derives the
// coupled positions anew from the saved model at each sample.
export async function inspectFollowTravel(project, options, signal) {
  const { id, values, steps } = options;
  if (
    Object.keys(options).some((k) => !['id', 'values', 'steps'].includes(k)) ||
    !Number.isInteger(steps) ||
    steps < 1 ||
    steps > 60 ||
    !Array.isArray(values) ||
    !values.length
  )
    cableError('Für den Leitungsweg id, Zielwerte und 1 bis 60 Intervalle angeben.');
  const definition = project.followCables?.find((c) => c.id === id);
  if (!definition) cableError('Leitung nicht gefunden.');
  const motion = compileCadJointMotion(project);
  motion.preview(values);
  const initial = new Map(project.joints.joints.map((j) => [j.id, j.value]));
  let minRadius = null,
    minReserve = Infinity,
    firstWarning = null,
    warningCount = 0;
  for (let i = 0; i <= steps; i++) {
    if (i % 4 === 3) await new Promise((resolve) => setTimeout(resolve, 0));
    signal?.throwIfAborted();
    motion.reset();
    const pose = values.map(({ jointId, value }) => {
      const start = initial.get(jointId);
      return { jointId, value: i === steps ? value : start + ((value - start) * i) / steps };
    });
    const result = evaluateFollowCable(project, definition, motion.preview(pose).placements);
    if (result.minRadius !== null) minRadius = Math.min(minRadius ?? Infinity, result.minRadius);
    minReserve = Math.min(minReserve, result.reserve);
    if (!result.ok) {
      warningCount++;
      firstWarning ??= { index: i, values: pose, warnings: result.warnings };
    }
  }
  const mm = (v) => v.toLocaleString('de-DE', { maximumFractionDigits: 2 }) + ' mm';
  const summary = [
    definition.name + ' · ' + (steps + 1) + ' Stellungen geprüft.',
    'Kleinste Reserve ' + mm(minReserve) + '.',
    minRadius === null ? '' : 'Kleinster Radius ' + mm(minRadius) + '.',
    firstWarning
      ? warningCount +
        ' Stellungen mit Warnung. Erste bei ' +
        Math.round((100 * firstWarning.index) / steps) +
        ' % des Weges. ' +
        firstWarning.warnings.join(' ')
      : 'Keine Warnung an den Prüfpunkten.',
    'Zwischen den Stichproben können Kontakte auftreten.',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    id,
    samples: steps + 1,
    minRadius,
    minReserve,
    warningCount,
    firstWarning,
    ok: !warningCount,
    continuous: false,
    summary,
  };
}

export function editFollowCable(project, { action, ...options }) {
  const list = project.followCables ?? [];
  if (action === 'update') {
    const old = list.find((c) => c.id === options.id);
    if (!old) cableError('Leitung nicht gefunden.');
    const definition = createFollowCable(project, { ...options, leftId: old.leftId, rightId: old.rightId });
    const report = evaluateFollowCable(project, definition);
    project.followCables = validateFollowCables(list.map((c) => c === old ? definition : c));
    return { definition, summary: report.summary, warnings: report.warnings };
  }
  if (action === 'reroute' && Object.keys(options).length === 2 && Object.hasOwn(options, 'direction')) {
    const index = list.findIndex((d) => d.id === options.id);
    if (index < 0) cableError('Leitung nicht gefunden.');
    const definition = { ...list[index], direction: options.direction };
    const report = evaluateFollowCable(project, definition);
    project.followCables = validateFollowCables(list.map((c, i) => (i === index ? definition : c)));
    return { definition, summary: report.summary, warnings: report.warnings };
  }
  if (action === 'remove' && Object.keys(options).length === 1) {
    const definition = list.find((c) => c.id === options.id);
    if (!definition) cableError('Leitung nicht gefunden.');
    project.followCables = list.filter((c) => c !== definition);
    if (!project.followCables.length) delete project.followCables;
    return { definition, summary: definition.name + ' entfernen.' };
  }
  if (action !== 'add' || !options.leftId || !options.rightId || Object.hasOwn(options, 'values'))
    cableError('Leitung mit add und zwei Anschlüssen anlegen oder mit remove und id entfernen.');
  const result = inspectFollowCable(project, options);
  project.followCables = validateFollowCables([...list, result.definition]);
  return result;
}

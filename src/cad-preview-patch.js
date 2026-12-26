import { expandMachineParts } from './cad-machine-parts.js';
import { planCableRoute, cableRouteCommands } from './cad-cable-route.js';

const endpoint = {
  type: 'array',
  minItems: 3,
  maxItems: 3,
  items: { type: 'number', minimum: -100000, maximum: 100000 },
};
const partId = { type: 'string', minLength: 1, maxLength: 200 };
export const cableCommandSchema = {
  type: 'object',
  description:
    'Separate command. Supply start and end world points or leftId and rightId to choose ports. Creates a static native cable at the current pose. Use route_cable to inspect first.',
  additionalProperties: false,
  required: ['op', 'as'],
  properties: {
    op: { const: 'routeCable' },
    as: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,47}$' },
    start: endpoint,
    end: endpoint,
    leftId: partId,
    rightId: partId,
    diameter: { type: 'number', minimum: 0.1, maximum: 250 },
    bendRadius: { type: 'number', minimum: 0.1, maximum: 3000 },
    clearance: { type: 'number', minimum: 0, maximum: 1000 },
    color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' },
  },
};

const native = new Set([
  'create',
  'update',
  'transform',
  'group',
  'copy',
  'folder',
  'layer',
  'assign',
  'joint',
  'tool',
  'mark',
  'delete',
  'workplane',
]);
const targets = new Set([
  'target',
  'targets',
  'other',
  'rootId',
  'ids',
  'parent',
  'parentId',
  'childId',
  'folder',
  'layer',
  'leftId',
  'rightId',
  'nodeId',
  'id',
]);
export function expandMachineCommands(commands, project) {
  if (Array.isArray(commands) && commands.some((c) => c?.op === 'routeCable')) {
    if (commands.length !== 1) throw Error('Leitung einzeln planen, damit alle Hindernisse berücksichtigt werden.');
    const { as, ...options } = commands[0];
    delete options.op;
    if (!as || Object.keys(options).some((k) => !Object.hasOwn(cableCommandSchema.properties, k)))
      throw Error('Für die Leitung einen Alias und Anschlüsse in der aktuellen Stellung angeben.');
    const expanded = cableRouteCommands(planCableRoute(project, options), as);
    if (expanded.length > 200) throw Error('Zu viele Bögen für einen Auftrag.');
    return expanded;
  }
  if (!Array.isArray(commands) || !commands.some((c) => c?.op === 'machine')) return commands;
  if (commands.length > 200) throw Error('Auftrag zu groß.');
  const out = [];
  for (const command of commands) {
    out.push(...(command?.op === 'machine' ? expandMachineParts(command) : [command]));
    if (out.length > 200) throw Error('Mehr als 200 Einzelbefehle. Baugruppen auf mehrere Vorschauen aufteilen.');
  }
  return out;
}
export function geometryPreview(commands) {
  return Array.isArray(commands) && commands.length > 0 && commands.every((c) => native.has(c?.op));
}
export function continuePreview({ request, controller, results, checking, patches, featureScope }) {
  const id = request.patchPreviewId;
  if (id === undefined) return null;
  if (typeof id !== 'string' || !id || id.length > 200 || controller.revision() !== request.revision)
    throw Object.assign(Error('Vorschau und aktuelle Revision angeben.'), { code: 'STALE_REVISION' });
  const original = results.get(id),
    source = original && controller.getPreview(id);
  const saved = original && patches.get(original);
  if (
    !source?.project ||
    source.revision !== request.revision ||
    !saved ||
    checking.has(id) ||
    featureScope?.items?.length
  )
    throw Object.assign(Error('Nur eine fertige Geometrievorschau derselben Revision fortsetzen.'), {
      code: 'PREVIEW_MISSING',
    });
  const aliases = original.aliases ?? {};
  function resolve(value, key) {
    if (
      typeof value === 'string' &&
      targets.has(key) &&
      value.startsWith('$') &&
      Object.hasOwn(aliases, value.slice(1))
    )
      return structuredClone(aliases[value.slice(1)]);
    if (Array.isArray(value)) return value.map((v) => resolve(v, key));
    if (value && typeof value === 'object') {
      if (typeof value.as === 'string' && Object.hasOwn(aliases, value.as))
        throw Error('Bereits verwendeter Alias: ' + value.as);
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, k)]));
    }
    return value;
  }
  return { project: source.project, aliases, checks: saved, resolve };
}

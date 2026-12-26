import { cadPoint } from './cad-affine.js';
import { applyCadJointRequest } from './cad-joints-data.js';
import { equalCadViewInput, prepareCadTranslationView } from './cad-translation-view.js';
import { flags } from './organization.js';

const only = (item, keys) =>
  item && Object.getPrototypeOf(item) === Object.prototype && Object.keys(item).every((key) => keys.includes(key));
const triple = (v) => Array.isArray(v) && v.length === 3 && Array.from(v).every(Number.isFinite);

// Keep this subset deliberately narrow. Each edit is a root translation, optionally
// followed by rebinding existing joint frames. Unsupported requests go through the
// original router including its native source, range, lock and reference checks.
export function prepareCadBatchTranslation(baseline, project, operation, prior) {
  const commands = operation?.commands;
  if (
    operation?.kind !== 'batch' ||
    !only(operation, ['kind', 'commands']) ||
    !Array.isArray(commands) ||
    !commands.length ||
    commands.length > 200 ||
    !prior?.scene ||
    baseline.attachedSketch ||
    !equalCadViewInput(baseline, project)
  )
    return;
  const nodes = [...project.nodes],
    moves = [],
    bindings = [];
  for (const command of commands) {
    if (command?.op === 'joint' && command.action === 'rebind') {
      if (!moves.length) return;
      bindings.push(command);
      continue;
    }
    if (bindings.length) return;
    const update = command?.op === 'update';
    if (
      update
        ? !only(command, ['op', 'target', 'set']) || !only(command.set, ['pos'])
        : command?.op !== 'transform' ||
          !only(command, ['op', 'target', 'translate', 'position', 'space']) ||
          ![undefined, 'local', 'world'].includes(command.space) ||
          Object.hasOwn(command, 'translate') === Object.hasOwn(command, 'position')
    )
      return;
    const p = update ? command.set.pos : (command.position ?? command.translate);
    let id = command.target;
    if (only(id, ['rootId', 'path']) && Array.isArray(id.path) && !id.path.length) id = id.rootId;
    if (!triple(p) || typeof id !== 'string' || id.startsWith('$')) return;
    const index = nodes.findIndex((n) => n.id === id),
      node = nodes[index];
    if (!node || node.kind !== 'cad' || flags(node, project).locked) return;
    const transform = [...node.transform];
    let delta = p;
    if (update || command.position) {
      const bounds = node.stats?.bounds;
      if (!bounds) return;
      const current = cadPoint(
        transform,
        bounds.min.map((v, k) => (v + bounds.max[k]) / 2),
      );
      delta = p.map((v, k) => v - current[k]);
    }
    for (let k = 0; k < 3; k++) transform[12 + k] += delta[k];
    nodes[index] = { ...node, transform };
    moves.push({ op: command.op, target: command.target });
  }
  const candidate = { ...project, nodes };
  const view = prepareCadTranslationView(baseline, candidate, prior, null);
  if (!view) return;
  const metadata = { aliases: {}, changes: moves, warnings: [] };
  if (bindings.length) {
    const reports = bindings.map(({ op, ...request }) => {
      const report = applyCadJointRequest(candidate, request);
      const commandIndex = moves.length + 1;
      moves.push({ op, action: request.action, affectedIds: report.affectedIds });
      return { commandIndex, tool: op, ...report };
    });
    metadata.report = { meshOperations: reports };
    metadata.jointReport = {
      affectedIds: [...new Set(reports.flatMap((r) => r.affectedIds))],
      placements: [],
      metadataOnly: true,
      constructedIds: [],
      counts: {},
      actions: reports.length,
    };
  }
  return { candidate, metadata, view };
}

import { compileProgram, newProgram } from './cad-motion-program.js';
import { inspectTable, tableText } from './cad-motion-table.js';
import { compileMotionTracks } from './cad-motion-tracks.js';
export const PROGRAM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  description:
    'Embedded offline joint programs. list returns programs and a template. save replaces or creates by program.id, remove deletes by id. check/play accept id or a temporary program. All except list require revision. PTP targets a named position, LIN moves in world Z mm, GRIP uses opening mm, WAIT seconds, PICK and DROP use rootId. No hardware commands.',
  properties: {
    action: { type: 'string', enum: ['list', 'check', 'play', 'save', 'remove'] },
    revision: { type: 'string' },
    tableZ: { type: 'number', description: 'Table height in world mm for check and play, default 0.' },
    tableGap: { type: 'number', minimum: 0, description: 'Minimum moving-part clearance in mm, default 0.' },
    id: { type: 'string' },
    program: {
      type: 'object',
      description:
        'Use template from list. positions [{name,q}] are in binding order in degrees/mm. steps [{kind,target?,value?,speed?,accel?,rootId?,disabled?}]. PTP, LIN and GRIP require speed and accel. tool {rootId,point:[x,y,z]} local mm. gripper {id,zero,scale} gives opening = zero + scale * joint value.',
    },
  },
};
export async function programAccess(controller, args, view, signal) {
  const p = controller.readSnapshot(),
    revision = controller.revision(),
    list = p.motionPrograms ?? [];
  if (!args || Object.keys(args).some((k) => !Object.hasOwn(PROGRAM_SCHEMA.properties, k)))
    throw Error('Ungültiger Programmauftrag.');
  const { action, id, program } = args;
  if (action === 'list')
    return {
      revision,
      programs: structuredClone(list),
      template: p.joints?.joints.some((j) => j.kind !== 'fixed') ? newProgram(p) : null,
    };
  if (revision !== args.revision) throw Object.assign(Error('Projekt geändert.'), { code: 'STALE_REVISION' });
  if (!PROGRAM_SCHEMA.properties.action.enum.includes(action)) throw Error('Unbekannter Programmbefehl.');
  const a = program ?? list.find((t) => t.id === id);
  if (!a) throw Error('Programm fehlt.');
  const seq = action === 'remove' ? null : compileProgram(p, a);
  if (action === 'save' || action === 'remove') {
    if (action === 'save' && !program) throw Error('Programm angeben.');
    const r = await controller.preview(
      { kind: 'motionProgram', request: { action, program, id } },
      { revision, label: 'Bewegungsprogramm' },
    );
    if (signal?.aborted) {
      controller.discard(r.previewId);
      signal.throwIfAborted();
    }
    const result = controller.apply({ revision, previewId: r.previewId });
    return { revision: result.revision, changed: result.changed, id: action === 'remove' ? id : a.id };
  }
  const table = view?.motionSurfaces
    ? await inspectTable(p, seq, view.motionSurfaces, {
        level: args.tableZ,
        margin: args.tableGap,
        check() {
          signal?.throwIfAborted();
          if (revision !== controller.revision())
            throw Object.assign(Error('Projekt geändert.'), { code: 'STALE_REVISION' });
        },
      })
    : null;
  if (action === 'play') {
    if (table?.first) throw Error('Start gesperrt · ' + tableText(table.first, table.level, table.margin, seq.fps));
    const tracks = compileMotionTracks(p, seq);
    let frame = 0;
    await controller.motionSequence(
      { revision, frames: seq.frames, jointIds: seq.jointIds, fps: seq.fps },
      {
        signal,
        view: {
          setJointPreview: (placements) => view.setJointPreview(tracks.place(placements, frame++)),
          clearJointPreview: (options) => view.clearJointPreview(options),
        },
      },
    );
  }
  return {
    id: a.id,
    revision,
    frames: seq.frames.length,
    fps: seq.fps,
    duration: (seq.frames.length - 1) / seq.fps,
    closed: seq.closed,
    table,
    scope: table
      ? 'Kinematics and moving meshes against horizontal plane per frame. No self-collision or load check.'
      : 'Kinematics only. No collision or load check.',
  };
}

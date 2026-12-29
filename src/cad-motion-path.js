import { compileProgram, newProgram } from './cad-motion-program.js';
import { compileCadJointMotion } from './cad-joints-data.js';
import { planJointPath } from './cad-joint-path.js';

// PTP moves use one common interpolation parameter for all axes. Easing
// therefore changes the timing but preserves the entire certified segment.
export async function planMotionProgram(project, options, signal) {
  const report = await planJointPath(project, options, signal);
  if (report.status !== 'clear') return { report };
  const spatial = !!options.axes;
  const draft = newProgram(project, spatial ? 'Raumbahn' : 'XY-Bahn');
  delete draft.gripper;
  delete draft.tool;
  const solver = compileCadJointMotion(project);
  const byId = new Map(project.joints.joints.map((j) => [j.id, j]));
  const speeds =
    options.speeds ??
    (spatial ? report.axes.map((id) => (byId.get(id).kind === 'prismatic' ? 120 : 45)) : [60, 32, 180]);
  let from = report.axes.map((id) => byId.get(id).value);
  for (const [i, point] of report.points.entries()) {
    const placed = solver.preview(report.axes.map((jointId, i) => ({ jointId, value: point[i] })));
    const values = new Map(placed.values.map((v) => [v.jointId, v.value]));
    const q = draft.bindings.map(([id]) => values.get(id));
    const name = 'P' + (i + 1);
    const duration = Math.max(...point.map((v, j) => Math.abs(v - from[j]) / speeds[j]));
    const prev = draft.positions.at(-1).q;
    const distance = Math.max(...q.map((v, j) => Math.abs(v - prev[j])));
    draft.positions.push({ name, q });
    draft.steps.push({ kind: 'PTP', target: name, speed: duration ? distance / duration : 1, accel: 500 });
    from = point;
  }
  signal?.throwIfAborted();
  const sequence = compileProgram(project, draft);
  return { report, draft, programSeconds: (sequence.frames.length - 1) / sequence.fps };
}

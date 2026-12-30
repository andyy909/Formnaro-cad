export const check = (ok, message = 'Ungültiges Bewegungsprogramm.') => {
  if (!ok) throw Error(message);
};
const text = (s) => typeof s === 'string' && s.trim() && s.length <= 200;
const finite = (n) => Number.isFinite(n) && Math.abs(n) <= 1e6;
const tuple = (a, n) => Array.isArray(a) && a.length === n && a.every(finite);
const record = (o, keys) =>
  check(o && Object.getPrototypeOf(o) === Object.prototype && Object.keys(o).every((k) => keys.split(' ').includes(k)));
export function validatePrograms(list) {
  check(Array.isArray(list) && list.length <= 64);
  const ids = new Set();
  for (const a of list) {
    record(a, 'id name bindings positions steps tool gripper loop');
    check(text(a.id) && text(a.name) && !ids.has(a.id) && typeof a.loop === 'boolean');
    ids.add(a.id);
    check(Array.isArray(a.bindings) && a.bindings.length > 0 && a.bindings.length <= 256);
    const axes = new Set();
    for (const b of a.bindings) {
      check(
        Array.isArray(b) &&
          b.length === 4 &&
          b.every(text) &&
          !axes.has(b[0]) &&
          ['revolute', 'prismatic'].includes(b[1]),
      );
      axes.add(b[0]);
    }
    check(Array.isArray(a.positions) && a.positions.length <= 2000 && Array.isArray(a.steps) && a.steps.length <= 2000);
    const names = new Set();
    for (const p of a.positions) {
      record(p, 'name q');
      check(
        text(p.name) && !names.has(p.name) && tuple(p.q, axes.size),
        'Position prüfen. Namen müssen eindeutig sein.',
      );
      names.add(p.name);
    }
    if (a.tool !== undefined) {
      record(a.tool, 'rootId point');
      check(text(a.tool.rootId) && tuple(a.tool.point, 3));
    }
    if (a.gripper !== undefined) {
      record(a.gripper, 'id zero scale');
      check(text(a.gripper.id) && finite(a.gripper.zero) && finite(a.gripper.scale) && a.gripper.scale !== 0);
    }
    for (const s of a.steps) {
      record(s, 'kind target value speed accel rootId disabled');
      check(['PTP', 'LIN', 'WAIT', 'GRIP', 'PICK', 'DROP'].includes(s.kind));
      if (s.disabled !== undefined) check(typeof s.disabled === 'boolean');
      if (s.kind === 'PTP') check(text(s.target));
      if (['PICK', 'DROP'].includes(s.kind)) check(text(s.rootId));
      if (['WAIT', 'LIN', 'GRIP'].includes(s.kind)) check(finite(s.value) && (s.kind === 'LIN' || s.value >= 0));
      for (const k of ['speed', 'accel'])
        if (['PTP', 'LIN', 'GRIP'].includes(s.kind))
          check(finite(s[k]) && s[k] > 0, 'Tempo und Beschleunigung müssen positiv sein.');
      for (const k of ['value', 'speed', 'accel']) if (s[k] !== undefined) check(finite(s[k]));
      for (const k of ['rootId', 'target']) if (s[k] !== undefined) check(text(s[k]));
    }
  }
  check(JSON.stringify(list).length <= 4000000, 'Bewegungsprogramme zu groß.');
  return structuredClone(list);
}

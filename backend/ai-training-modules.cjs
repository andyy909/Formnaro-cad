'use strict';
const fs = require('node:fs');
const path = require('node:path');
const probes = {
  ...require('../ai/training/drills.json'),
  thread: require('../ai/training/threads.json'),
  tap: require('../ai/training/taps.json'),
  sleeve: require('../ai/training/sleeves.json'),
  xy: require('../ai/training/xy.json'),
  clarify: [],
  dialog: [],
  reply: [],
};
const free = require('../ai/training/retention.json');
const names = {
  through: 'Durchgangsbohrungen',
  blind: 'Sacklöcher',
  thread: 'Gewinde',
  tap: 'Gewindeschnitt',
  xy: 'Bohrpositionen',
  sleeve: 'Distanzhülsen',
  workshop: 'Szenenübungen DE/EN',
  survey: 'Bauteilprüfung DE/EN',
  datum: 'Plattenbezug DE/EN',
  clarify: 'Rückfragen',
  dialog: 'Mehrere Rückfragen',
  reply: 'Kombinierte Antworten',
  clarifyEn: 'Englische Rückfragen',
  dialogEn: 'Englische Dialoge',
  replyEn: 'Englische Antworten',
};
const kind = (key) => Object.hasOwn(names, key);
function assemble(parent, records, exists) {
  const revised = new Set();
  const active = {},
    seen = new Set();
  let id = parent,
    selectedCore;
  while (true) {
    if (seen.has(id) || !exists(id)) throw Error('Modulkette unvollständig.');
    seen.add(id);
    const rec = records.get(id);
    if (rec?.mode === 'train') {
      // A new core can continue a complete laboratory package. Resolve each
      // earlier adapter from its training record, never from a cached summary.
      if (rec.inheritModules === true) {
        const previous = records.get(rec.parent);
        if (previous?.mode !== 'module' && !(previous?.mode === 'train' && previous.inheritModules === true))
          throw Error('Vorgängerpaket für Grundkörper fehlt.');
        selectedCore ??= id;
        id = rec.parent;
        continue;
      }
      if (revised.size) throw Error('Fehlendes Vorgängermodul.');
      if (
        (active.replyEn && !active.dialogEn) ||
        (active.dialogEn && !active.clarifyEn) ||
        (active.clarifyEn && !['through', 'blind', 'xy'].every((k) => active[k]))
      )
        throw Error('Englisches Dialogpaket unvollständig.');
      return { core: selectedCore ?? id, active };
    }
    if (rec?.mode !== 'module' || !kind(rec.add) || (active[rec.add] && !revised.has(rec.add)))
      throw Error('Ungültige Modulkette.');
    active[rec.add] ??= id;
    revised.delete(rec.add);
    if (rec.replace === true) revised.add(rec.add);
    id = rec.parent;
  }
}
function planModules(plan, input, records, root, validId) {
  const previous = records.get(plan.parent);
  if (plan.mode !== 'module' && previous?.mode !== 'module' && previous?.inheritModules !== true) return;
  if (plan.mode === 'train') throw Error('Für ein weiteres Modul bitte „Modul hinzufügen“ wählen.');
  const stack = assemble(
    plan.parent,
    records,
    (id) =>
      validId(id) &&
      (records.get(id)?.bundled ||
        ['adapter_config.json', 'adapter_model.safetensors'].every((f) => fs.existsSync(path.join(root, id, f)))),
  );
  plan.stack = stack;
  if (plan.mode === 'module') {
    const k = input.add;
    if (k === 'reply' && !stack.active.dialog) throw Error('Zuerst das Modul für mehrere Rückfragen ergänzen.');
    if (k === 'dialog' && !['clarify', 'xy', 'through', 'blind'].every((key) => stack.active[key]))
      throw Error('Zuerst Bohrungen, Positionen und Rückfragen ergänzen.');
    if (typeof k !== 'string' || !Object.hasOwn(probes, k) || Boolean(stack.active[k]) !== (input.replace === true))
      throw Error('Bitte ein neues Fachmodul auswählen.');
    if (![400, 1600, 4800, 10000].includes(input.count) || ![1, 2, 3].includes(input.epochs))
      throw Error('Ungültiger Trainingsumfang.');
    Object.assign(plan, {
      add: k,
      replace: input.replace === true,
      epochs: input.epochs,
      count: input.count,
      repeat: 0,
      own: [],
      name:
        records.get(stack.core).name.slice(0, 37) +
        ' · ' +
        Object.keys(probes)
          .filter((x) => x === k || stack.active[x])
          .map((x) => names[x])
          .join(' + '),
    });
  }
}
function total(plan, baseCount) {
  return (
    baseCount +
    free.length +
    Object.keys(probes)
      .filter((k) => plan.add === k || plan.stack.active[k])
      .reduce((n, k) => n + probes[k].length, 0)
  );
}
function summary(plan, id, read, score) {
  const before = [...read('before'), ...read('extra-before')];
  const after = [...read('after'), ...read('extra-after')];
  if (
    after.length !== before.length ||
    after.length !== total(plan, read('after').length) ||
    after.some((r, i) => r.text !== before[i].text || JSON.stringify(r.expected) !== JSON.stringify(before[i].expected))
  )
    throw Error('Aufgaben stimmen nicht überein.');
  const active = { ...plan.stack.active };
  if (plan.add) active[plan.add] = id;
  function group(filter) {
    const old = before.filter(filter),
      next = after.filter(filter);
    return {
      before: score(old),
      after: score(next),
      identical: next.filter((r, i) => r.raw === old[i].raw).length,
      lost: next.filter((r, i) => !r.ok && old[i].ok).length,
      gained: next.filter((r, i) => r.ok && !old[i].ok).length,
      confirmed: next.filter((r) => r.ok && r.geometry?.valid).length,
      routed: next.filter((r) => r.route === (['fixed', 'free'].includes(r.group) ? 'core' : r.group)).length,
    };
  }
  const items = {};
  for (const k of Object.keys(active)) if (probes[k]?.length) items[k] = group((r) => r.group === k);
  return {
    core: plan.stack.core,
    active,
    total: after.length,
    bodies: group((r) => ['fixed', 'free'].includes(r.group) && r.expected !== null),
    fixed: group((r) => r.group === 'fixed' && r.expected !== null),
    free: group((r) => r.group === 'free'),
    items,
  };
}
// Compare the previous abilities to the point just before this module was added.
// A later replacement must not hide a regression inherited from the first edition.
function review(previous, current, added) {
  const key = (r) => JSON.stringify([r.group, r.text, r.expected]);
  const byKey = new Map(previous.map((r) => [key(r), r]));
  if (
    byKey.size !== previous.length ||
    previous.length !== current.length ||
    new Set(current.map(key)).size !== current.length ||
    current.some((r) => !byKey.has(key(r)))
  )
    return null;
  const old = { total: 0, same: 0, lost: 0, gained: 0, correct: 0, rerouted: 0 };
  const problems = [];
  let total = 0,
    correct = 0;
  for (const row of current) {
    const was = byKey.get(key(row));
    if (row.group !== added) {
      old.total++;
      if (was.raw === row.raw) old.same++;
      if (was.route !== row.route) old.rerouted++;
      if (was.ok && !row.ok) old.lost++;
      if (!was.ok && row.ok) old.gained++;
      if (row.ok) old.correct++;
      if (was.raw !== row.raw || was.ok !== row.ok)
        problems.push({
          text: row.text,
          note: was.ok && !row.ok ? 'Alter Treffer verloren' : !was.ok && row.ok ? 'Neu gelöst' : 'Antwort verändert',
          before: was.raw,
          after: row.raw,
        });
      continue;
    }
    total++;
    if (row.ok) correct++;
    if (row.ok && (!row.geometry || row.geometry.valid)) continue;
    const note = row.ok
      ? 'Geometrie nicht bestätigt'
      : !row.valid
        ? 'Ungültiger Befehl'
        : !row.expected
          ? 'Unerwünschter Befehl'
          : !row.command
            ? 'Auftrag ausgelassen'
            : row.command.target !== row.expected.target
              ? 'Falsches Zielteil'
              : 'Maße oder Drehrichtung';
    problems.push({ text: row.text, note, before: was.raw, after: row.raw });
  }
  return { old, total, correct, problems };
}

function reviewRun(root, records, id, validId, results) {
  const current = records.get(id);
  if (!current?.add || !results.transfer) return null;
  let first = current;
  const visited = new Set();
  while (first?.replace === true && !visited.has(first.id)) {
    visited.add(first.id);
    const parent = records.get(first.parent);
    if (!parent || parent.add !== current.add) break;
    first = parent;
  }
  if (!validId(first.id)) return null;
  const readFile = (name) => JSON.parse(fs.readFileSync(path.join(root, first.id, name + '.json'), 'utf8'));
  if (!fs.existsSync(path.join(root, first.id, 'transfer.json'))) return null;
  const base = [...readFile('before'), ...readFile('extra-before'), ...readFile('transfer').before];
  const now = [...results.rows, ...results.extra, ...results.transfer.after];
  return review(base, now, current.add);
}
module.exports = { planModules, summary, total, assemble, review, reviewRun };

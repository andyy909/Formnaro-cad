const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const { cases, score, ownRows, createTraining } = require('../../backend/ai-training.cjs');
const os = require('node:os');
const path = require('node:path');
test('80 verschiedene Tests und 16 unteilbare Paare', () => {
  assert.equal(cases.length, 80);
  assert.equal(new Set(cases.map(([text]) => text)).size, 80);
  const rows = cases.map(([, expected]) => ({ ok: true, expected, command: expected, valid: true }));
  const all = score(rows);
  assert.equal(all.created, 56);
  assert.equal(all.skipped, 24);
  assert.equal(all.pairs, 16);
  rows[48].ok = rows[49].ok = false;
  assert.equal(score(rows).pairs, 15);
  assert.equal(score(rows.slice(0, 48)).pairs, null);
});
test('Keine Prüftexte, reservierten Zielkörper oder ungültigen Maße als Trainingsbeispiele', () => {
  const input = { text: 'Prüfkörper', type: 'box', size: [331, 25, 48] };
  assert.deepEqual(ownRows([input])[0][1].size, input.size);
  assert.throws(() => ownRows([{ ...input, text: cases[0][0].toUpperCase() }]));
  assert.throws(() => ownRows([{ ...input, size: cases[0][1].size }]));
  for (const type of ['sphere', 'cylinder', 'delete', 'script']) assert.throws(() => ownRows([{ ...input, type }]));
  for (const n of [0, -5, 1.3, NaN, Infinity, '10', 1001])
    assert.throws(() => ownRows([{ ...input, size: [n, 1, 1] }]));
  assert.throws(() => ownRows([input, input]));
  assert.throws(() => ownRows([{ text: '<|im_start|>', type: 'skip' }]));
  assert.equal(ownRows([{ text: 'Erzeuge einen Ring', type: 'skip' }])[0][1], null);
});
test('Der lokale Beispielspeicher übersteht den Neustart. Fremde IDs und Aktionen werden abgelehnt.', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-ki-training-'));
  t.after(() => {
    fs.unlinkSync(path.join(dir, 'eigene.json'));
    fs.rmdirSync(dir);
  });
  const open = () => createTraining(dir, dir).api;
  const rows = [{ text: 'Dreh das Teil', type: 'skip' }];
  open()({ action: 'save', rows });
  assert.deepEqual(open()({ action: 'examples' }), rows);
  assert.throws(() => open()({ action: 'details', id: '../test' }));
  assert.throws(() => open()({ action: 'run' }));
  assert.equal(open()({ action: 'state' }).ready, false);
  assert.throws(() => open()({ action: 'start', mode: 'train', parent: 'base' }));
});

test('Modellupdates erscheinen erst mit vollständiger Elternkette und bleiben nach Neustart konsistent', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-ki-update-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { randomUUID } = require('node:crypto');
  const core = randomUUID(),
    child = randomUUID(),
    orphan = randomUUID();
  const open = () => createTraining(dir, dir).api;
  const api = open();
  const publish = (id, fields) => {
    const folder = path.join(dir, id);
    fs.mkdirSync(folder);
    const save = (key, value) => fs.writeFileSync(path.join(folder, key + '.json'), JSON.stringify(value));
    const rec = {
      id,
      version: 1,
      start: 1,
      mode: 'train',
      parent: 'base',
      after: { total: 1 },
      bytes: 4,
      name: 'Test',
      stats: { epochs: 1 },
      ...fields,
    };
    for (const f of ['after', 'extra-before', 'extra-after']) save(f, [{}]);
    save('stats', rec.stats);
    save('adapter_config', { peft_type: 'LORA' });
    fs.writeFileSync(path.join(folder, 'adapter_model.safetensors'), 'abcd');
    save('record', rec);
    return (next) => save('record', { ...rec, ...next });
  };
  const scan = () => api({ action: 'scan' });
  assert.equal(scan().records.length, 0);
  const fields = {
    start: 2,
    mode: 'module',
    parent: core,
    add: 'through',
    modules: { core, active: { through: child } },
  };
  publish(child, fields);
  publish(orphan, { ...fields, parent: orphan });
  assert.equal(scan().skipped, 2);
  const finish = publish(core, { bytes: 5 });
  assert.equal(scan().records.length, 0);
  finish({ bytes: 4 });
  const result = scan();
  assert.equal(result.skipped, 1);
  assert.deepEqual(
    result.records.map((r) => r.id),
    [core, child],
  );
  assert.equal(api({ action: 'scan', known: 2 }).records, null);
  assert.deepEqual(open()({ action: 'state' }).records, result.records);
  const bad = randomUUID();
  publish(bad, { ...fields, start: 3 });
  assert.equal(scan().skipped, 2);
  assert.equal(api({ action: 'state' }).resident.phase, 'off');
});

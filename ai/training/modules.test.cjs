const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { assemble, planModules, total } = require('../../backend/ai-training-modules.cjs');
const records = () =>
  new Map([
    ['basic', { mode: 'train', name: 'Meine Formnaro-KI' }],
    ['first', { mode: 'module', parent: 'basic', add: 'through' }],
    ['full', { mode: 'module', parent: 'first', add: 'blind' }],
  ]);
test('Grundkörper und beide Erweiterungen bilden eine Kette ohne Kopien', () => {
  const map = records();
  assert.deepEqual(
    assemble('full', map, () => true),
    { core: 'basic', active: { through: 'first', blind: 'full' } },
  );
  assert.throws(() => assemble('full', map, (key) => key !== 'basic'));
  map.get('first').parent = 'full';
  assert.throws(() => assemble('full', map, () => true));
});
test('Nachtrainierte Grundkörper übernehmen das gewählte Paket und nur dessen Module', () => {
  const map = records();
  map.set('refined', { mode: 'train', parent: 'full', inheritModules: true, name: 'Neue Grundkörper' });
  map.set('next', { mode: 'module', parent: 'refined', replace: true, add: 'through' });
  assert.deepEqual(
    assemble('next', map, () => true),
    {
      core: 'refined',
      active: { through: 'next', blind: 'full' },
    },
  );
  assert.equal(assemble('full', map, () => true).core, 'basic');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'formnaro-carry-'));
  try {
    for (const id of map.keys()) {
      fs.mkdirSync(path.join(dir, id));
      for (const f of ['adapter_config.json', 'adapter_model.safetensors']) fs.writeFileSync(path.join(dir, id, f), '');
    }
    for (const mode of ['ask', 'test']) {
      const plan = { parent: 'refined', mode };
      planModules(plan, {}, map, dir, (id) => map.has(id));
      assert.deepEqual(plan.stack, { core: 'refined', active: { blind: 'full', through: 'first' } });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  assert.throws(() => assemble('next', map, (key) => key !== 'first'));
  map.get('refined').parent = 'basic';
  assert.throws(() => assemble('refined', map, () => true));
  map.get('refined').parent = 'next';
  assert.throws(() => assemble('refined', map, () => true));
});
test('Beim Überarbeiten bleibt pro Art nur die neue Version aktiv', () => {
  const map = records();
  map.set('next', { mode: 'module', parent: 'full', replace: true, add: 'through' });
  assert.deepEqual(
    assemble('next', map, () => true),
    { core: 'basic', active: { through: 'next', blind: 'full' } },
  );
  assert.deepEqual(
    assemble('full', map, () => true),
    { core: 'basic', active: { through: 'first', blind: 'full' } },
  );
  map.get('next').replace = false;
  assert.throws(() => assemble('next', map, () => true));
});
test('Neue Module, Grundkörper und Prüfung bleiben getrennt', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'formnaro-module-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const map = records();
  for (const key of map.keys()) {
    fs.mkdirSync(path.join(dir, key));
    for (const f of ['adapter_config.json', 'adapter_model.safetensors']) fs.writeFileSync(path.join(dir, key, f), '');
  }
  const plan = (parent, add, mode = 'module') => {
    const p = { parent, mode };
    planModules(p, { add, count: 400, epochs: 1 }, map, dir, (id) => map.has(id));
    return p;
  };
  assert.equal(total(plan('basic', 'blind'), 80), 152);
  assert.equal(total(plan('first', 'blind'), 80), 176);
  assert.equal(total(plan('full', 'thread'), 80), 200);
  assert.equal(total(plan('full', 'tap'), 80), 200);
  map.set('withThread', { mode: 'module', parent: 'full', add: 'thread' });
  fs.mkdirSync(path.join(dir, 'withThread'));
  for (const name of ['adapter_config.json', 'adapter_model.safetensors'])
    fs.writeFileSync(path.join(dir, 'withThread', name), '');
  assert.equal(total(plan('withThread', 'tap'), 80), 224);
  assert.equal(total(plan('basic', 'thread'), 80), 152);
  assert.equal(total(plan('full', null, 'test'), 80), 176);
  assert.equal(plan('basic', null, 'train').stack, undefined);
  assert.throws(() => plan('full', null, 'train'));
  assert.throws(() => plan('basic', 'constructor'));
  assert.throws(() => plan('base', 'through'));
  assert.throws(() => plan('first', 'through'));
  assert.throws(() => plan('first', '../../other'));
});
test('Durchbruch, dünner Boden und Bohrungsgrenzen am nativen CAD-Kern', async () => {
  const { verifyBore } = await import('./drill-geometry.mjs');
  const { loadCadKernel } = await import('../../src/cad-kernel-loader.js');
  const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
  for (const [diameter, depth] of [
    [2, 0],
    [24, 0],
    [2, 1],
    [24, 29],
    [9, 12],
  ]) {
    const v = verifyBore(oc, { op: 'drill', diameter, depth });
    assert.equal(v.valid, true);
    assert.equal(v.through, depth === 0);
    assert.ok(Math.abs(v.removed - Math.PI * (diameter / 2) ** 2 * (depth || 30)) < 0.001);
  }
  for (const [diameter, depth] of [
    [0, 0],
    [2, 30],
    [2, -1],
    [25, 4],
    [12.5, 0],
  ])
    assert.throws(() => verifyBore(oc, { op: 'drill', diameter, depth }));
});

test('Metrisches Rechtsgewinde und linksgängige Rundmutter haben die richtige Profilrichtung', async () => {
  const { verifyThread } = await import('./thread-geometry.mjs');
  const { loadCadKernel } = await import('../../src/cad-kernel-loader.js');
  const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
  const external = { op: 'thread', kind: 'external', diameter: 8, pitch: 1.25, length: 12, hand: 'right' };
  const nut = { op: 'thread', kind: 'nut', diameter: 12, pitch: 1.5, length: 8, hand: 'left' };
  for (const command of [external, nut]) {
    const g = verifyThread(oc, command);
    assert.ok(g.valid, g.error);
    assert.ok(g.maxError < 0.005);
    assert.ok(Math.abs(g.major - command.diameter) < 0.01);
    assert.ok(g.major > g.minor);
    assert.equal(g.hand, command.hand);
    assert.ok(Math.abs(g.size[0] - command.diameter * (command.kind === 'nut' ? 2 : 1)) < 0.003);
  }
  for (const update of [{ length: 2 }, { pitch: 0 }, { diameter: 9 }, { pitch: 1.5 }, { kind: 'flat' }])
    assert.throws(() => verifyThread(oc, { ...external, ...update }));
});

test('Gewindeschnitt erhält die vorhandene Bohrung, das Nachbarteil und den Sacklochboden', async () => {
  const { verifyTap } = await import('./tap-geometry.mjs');
  const { loadCadKernel } = await import('../../src/cad-kernel-loader.js');
  const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
  const parts = require('./tap-parts.json');
  for (const [target, diameter, pitch, depth, hand] of [
    ['plate', 5, 0.8, 0, 'left'],
    ['block', 8, 1.25, 6, 'right'],
  ]) {
    const c = { op: 'tap', target, diameter, pitch, depth, hand };
    let result;
    const g = verifyTap(oc, c, (r) => {
      result = r;
    });
    assert.ok(g.valid, g.error);
    assert.ok(g.base && g.open && g.rim && g.preserved);
    assert.equal(g.remaining, depth ? 6 : 0);
    assert.equal(result.before, parts[target].brep);
    assert.notEqual(result.before, result.after);
    assert.equal(result.other, parts[target === 'plate' ? 'block' : 'plate'].brep);
    for (const edit of [{ target: 'other' }, { depth: parts[target].size[2] }, { diameter: 16 }, { pitch: 4 }])
      assert.throws(() => verifyTap(oc, { ...c, ...edit }));
  }
});

test('Die Prüfung zeigt geerbte Fehler und verwirft ungleiche Aufgaben', () => {
  const { review } = require('../../backend/ai-training-modules.cjs');
  const a = { text: 'Alt', group: 'thread', route: 'thread', raw: 'null', expected: null, ok: true, valid: true };
  const b = {
    text: 'Neu',
    group: 'tap',
    route: 'tap',
    expected: { target: 'block' },
    raw: 'null',
    ok: false,
    valid: true,
  };
  const changed = { ...a, route: 'tap', raw: '{}', valid: false, ok: false };
  const r = review([a, b], [b, changed], 'tap');
  assert.equal(r.old.same, 0);
  assert.equal(r.old.lost, 1);
  assert.equal(r.old.rerouted, 1);
  assert.equal(r.problems.length, 2);
  assert.equal(review([a, b], [a, { ...b, text: 'Anders' }], 'tap'), null);
  assert.equal(review([a, b], [a, a], 'tap'), null);
});

test('Freie Positionen erkennen Rand, Nachbarlöcher und falsche Kernlöcher', async () => {
  const { verifyXY, readHoles, inspectXY } = await import('./xy-geometry.mjs');
  const { loadCadKernel } = await import('../../src/cad-kernel-loader.js');
  const { readCadBrep } = await import('../../src/cad-native-kernel.js');
  const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
  const stock = readCadBrep(oc, require('./xy-part.json').brep);
  const holes = readHoles(oc, stock);
  stock.delete();
  assert.equal(holes.length, 4);
  for (const [x, y, d] of [
    [16, 15, 6],
    [64, 15, 8],
    [16, 45, 10],
  ])
    assert.equal(inspectXY(holes, { op: 'pilot', x, y, diameter: d, hand: 'left' }), null);
  for (const [x, y, d] of [
    [16, 15, 8],
    [64, 45, 6],
    [18, 30, 6],
    [64, 15, 6],
  ])
    assert.ok(inspectXY(holes, { op: 'pilot', x, y, diameter: d, hand: 'right' }));
  for (const [x, y, d] of [
    [1, 25, 6],
    [77, 15, 6],
    [16, 15, 2],
    [60, 15, 6],
  ])
    assert.ok(inspectXY(holes, { op: 'bore', x, y, diameter: d, depth: 0 }));
  for (const depth of [0, 1, 9]) {
    const g = verifyXY(oc, { op: 'bore', x: 30, y: 31, diameter: 7, depth });
    assert.ok(g.valid && g.preserved);
    assert.equal(g.remaining, depth ? 10 - depth : 0);
  }
});
test('CAD-Arbeiter prüfen Befehle in Reihenfolge und lassen abgelehnte Aufgaben aus', async (t) => {
  const { Worker } = require('node:worker_threads');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'formnaro-xy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'after.json');
  const commands = [
    null,
    { op: 'bore', x: 32, y: 30, diameter: 5, depth: 3 },
    ...[1, 2, 3, 4].map((x) => ({ op: 'pilot', x: 16 + x, y: 15, diameter: 8, hand: 'left' })),
  ];
  fs.writeFileSync(file, JSON.stringify(commands.map((command) => ({ command, ok: true }))));
  const stats = await new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, 'geometry.mjs'), { workerData: dir });
    let result;
    w.on('message', (m) => {
      if (!m.progress) result = m;
    });
    w.on('error', reject);
    w.on('exit', (code) => (code ? reject(Error('worker failed')) : resolve(result)));
  });
  assert.deepEqual(stats, { tested: 5, matched: 1 });
  assert.deepEqual(
    JSON.parse(fs.readFileSync(file)).map((r) => r.geometry?.valid),
    [undefined, true, false, false, false, false],
  );
});

test('Englisches Dialogpaket benötigt seine Vorgänger und erbt unveränderte CAD-Module', () => {
  const map = records();
  for (const [key, parent] of [
    ['xy', 'full'],
    ['clarifyEn', 'xy'],
    ['dialogEn', 'clarifyEn'],
    ['replyEn', 'dialogEn'],
  ]) {
    map.set(key, { mode: 'module', add: key, parent });
  }
  const stack = assemble('replyEn', map, () => true);
  assert.equal(stack.active.replyEn, 'replyEn');
  assert.equal(stack.active.through, 'first');
  assert.equal(total({ stack }, 80), total({ stack: assemble('xy', map, () => true) }, 80));
  map.get('replyEn').parent = 'clarifyEn';
  assert.throws(() => assemble('replyEn', map, () => true), /unvollständig/);
});

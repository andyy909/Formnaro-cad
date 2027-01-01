import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadCadKernel } from '../../src/cad-kernel-loader.js';
import { exampleStep, readPart } from './survey-geometry.mjs';
import { inspectPart } from './survey.mjs';

const oc = await loadCadKernel({ print() {}, printErr() {} });
const samples = JSON.parse(readFileSync(new URL('./survey.json', import.meta.url)));
const bytes = samples.map((p) => exampleStep(oc, p));
function inspect(i, text, first, second, locked = false) {
  const commands = [first, second, ['preview', second?.[1]]];
  return inspectPart(oc, { text, bytes: bytes[i], locked }, async () => JSON.stringify(commands.shift()));
}
test('Toolauswahl erhält nur den Text und dann echte STEP-Messwerte', async () => {
  const raw = bytes[0].slice();
  const r = await inspect(0, 'Weite die linke Bohrung auf Ø11 auf.', ['widen', 'left', 11], ['radius', 'A']);
  assert.equal(r.trace[0].prompt, 'Auftrag: Weite die linke Bohrung auf Ø11 auf.');
  assert.match(r.trace[1].prompt, /A 1 6 through/);
  assert.equal(r.kind, 'Vorschau');
  assert.equal(r.values.changed.diameter, 11);
  assert.ok(Math.abs(r.values.removed - (14 * Math.PI * (121 - 36)) / 4) < 0.001);
  assert.deepEqual(bytes[0], raw);
  assert.equal(readPart(oc, bytes[0]).part.holes[0].diameter, 6);
});
test('Sackloch über zwei angrenzende Mantelflächen von unten vertiefen', async () => {
  const r = await inspect(2, 'Vertiefe das Loch auf 9 mm.', ['deep', 'only', 9], ['floor', 'A']);
  assert.equal(r.kind, 'Vorschau');
  assert.equal(r.values.changed.top, 18);
  assert.equal(r.values.changed.bottom, 9);
  assert.equal((await inspect(2, 'Vertiefe das Loch auf 15.', ['deep', 'only', 15], ['floor', 'A'])).kind, 'Stopp');
});
test('Doppeldeutiges X, leeres Lochbild und Sperre verhindern den Schnitt', async () => {
  const text = 'Erweitere die linke Bohrung auf 12 mm.',
    c = ['widen', 'left', 12];
  assert.equal((await inspect(5, text, c, ['ask'])).kind, 'Rückfrage');
  assert.equal((await inspect(4, text, c, ['none'])).kind, 'Stopp');
  assert.equal((await inspect(0, text, c, ['radius', 'A'], true)).kind, 'Stopp');
  assert.equal((await inspect(0, text, c, ['radius', 'B'])).kind, 'Abgelehnt');
  assert.equal((await inspect(0, text, c, ['axis', 'A'])).kind, 'Abgelehnt');
});
test('Zahl, Richtung, Verneinung und Einheit begrenzen die Vorschau', async () => {
  for (const t of [
    'Vertiefe rechts auf 8 Zoll.',
    'Vertiefe rechts auf 8 cm.',
    'Vertiefe rechts um 8 mm.',
    'Vertiefe rechts auf 8, bitte nicht.',
    'Vertiefe links auf 8.',
    'Vertiefe rechts auf 8 oder 10.',
    'Vertiefe rechts auf 9.',
    'Vertiefe rechts auf -8.',
  ]) {
    const r = await inspect(0, t, ['deep', 'right', 8], ['floor', 'C']);
    assert.equal(r.kind, 'Abgelehnt', t);
    assert.equal(r.trace.length, 1);
  }
});
test('Hülse, massive Platte und Mehrkörperdatei werden unterschieden', async () => {
  const r = await inspect(3, 'Miss die Wandstärke.', ['wall']);
  assert.equal(r.values.wall, 6.5);
  assert.equal((await inspect(0, 'Miss die Wandstärke.', ['wall'])).kind, 'Stopp');
  const several = await inspectPart(
    oc,
    { text: 'Außenmaße', bytes: exampleStep(oc, { ...samples[0], extra: true }) },
    async () => '["stock"]',
  );
  assert.equal(several.kind, 'Abgelehnt');
  assert.match(several.message, /Körper/);
});
test('Reststeg zum Nachbarloch, ohne den ursprünglichen Durchmesser doppelt abzuziehen', async () => {
  const input = await inspect(1, 'Erweitere das rechte Loch auf 22 mm.', ['widen', 'right', 22], ['radius', 'C']);
  assert.equal(input.kind, 'Stopp');
  assert.equal(input.values.gap, 0.5);
});

test('Ein richtig gewähltes Ziel allein löst keine Vorschau aus', async () => {
  for (const bad of [null, ['preview', 'C'], ['stop', 'size']]) {
    const replies = [['widen', 'left', 11], ['radius', 'A'], bad];
    const r = await inspectPart(oc, { text: 'Weite das linke Loch auf Ø11 auf.', bytes: bytes[0] }, async () =>
      JSON.stringify(replies.shift()),
    );
    assert.equal(r.trace.length, 3);
    assert.match(r.trace[2].prompt, /Zuwachs 5\nStegreserve 8.5/);
    assert.equal(r.kind, 'Abgelehnt');
    assert.equal(r.values.changed, undefined);
  }
});

test('Genau 1 mm ist zulässig, ein Hundertstel weniger blockiert auch bei KI-Freigabe', async () => {
  for (const [diameter, depth, kind] of [
    [21, 14, 'Vorschau'],
    [21.02, 14.01, 'Stopp'],
  ]) {
    const wide = await inspect(
      1,
      'Erweitere das rechte Loch auf ' + diameter + ' mm.',
      ['widen', 'right', diameter],
      ['radius', 'C'],
    );
    const deep = await inspect(2, 'Vertiefe das Loch auf ' + depth + ' mm.', ['deep', 'only', depth], ['floor', 'A']);
    assert.equal(wide.kind, kind, wide.message);
    assert.equal(deep.kind, kind, deep.message);
    assert.equal(wide.values.gap, kind === 'Vorschau' ? 1 : 0.99);
  }
});
test('Zwei Bohrungen am rechten Rand dürfen nicht durch den letzten Buchstaben aufgelöst werden', async () => {
  const part = {
    ...samples[5],
    holes: [
      [18, 19, 6, 'through'],
      [98, 14, 7, 'bottom', 5],
      [98, 38, 7, 'top', 5],
    ],
  };
  const source = exampleStep(oc, part);
  for (const [second, expected] of [
    [['ask'], 'Rückfrage'],
    [['floor', 'C'], 'Abgelehnt'],
  ]) {
    const replies = [['deep', 'right', 8], second, ['preview', 'C']];
    const res = await inspectPart(oc, { text: 'Vertiefe das rechte Loch auf 8 mm.', bytes: source }, async () =>
      JSON.stringify(replies.shift()),
    );
    assert.equal(res.kind, expected, res.message);
    assert.equal(res.trace.length, 2);
    assert.equal(res.values.changed, undefined);
  }
});

test('Deutsche Umlaute bilden keine Wortgrenze für Einheiten', async () => {
  for (const word of ['möchte', 'mo\u0308chte', 'müsste']) {
    const r = await inspect(
      0,
      'Ich ' + word + ' die linke Bohrung auf 9 mm erweitern.',
      ['widen', 'left', 9],
      ['radius', 'A'],
    );
    assert.equal(r.kind, 'Vorschau', r.message);
  }
  for (const unit of ['cm', 'm', 'Zoll', 'inch']) {
    const r = await inspect(
      0,
      'Ich möchte die linke Bohrung auf 9 ' + unit + ' erweitern.',
      ['widen', 'left', 9],
      ['radius', 'A'],
    );
    assert.equal(r.kind, 'Abgelehnt');
  }
});
test('Ein anderes Profil darf nicht unbemerkt als Bohrungsmessung beantwortet werden', async () => {
  for (const t of [
    'Den Durchgang zum Langloch umarbeiten.',
    'Turn the hole into a slot.',
    'Gewinde in die Bohrung schneiden.',
  ]) {
    const res = await inspect(0, t, ['measure', 'through'], ['axis', 'A']);
    assert.equal(res.kind, 'Abgelehnt');
    assert.equal(res.trace.length, 1);
    assert.match(res.message, /Profil/);
  }
});

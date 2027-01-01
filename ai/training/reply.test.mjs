import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { advanceReply, verifyValues, bareReply } from '../../src/cad-ai-replies.js';
const start = (keys = ['x', 'y', 'diameter', 'depth'], original = 'Sackloch auf der Platte, freie Position.') => ({
  original,
  questions: keys.map((field) => ({ field })),
  accepted: {},
});
const apply = (dialog, input, v) => advanceReply(dialog, input, JSON.stringify(v));

test('Mehrere Werte in beliebiger Reihenfolge, nur fehlende Felder offen', () => {
  let d = apply(start(), 'Y23 und Durchmesser 7', { y: 23, diameter: 7 });
  assert.equal(d.index, 0);
  d = apply(d, 'X47 und Ø7', { x: 47, diameter: 7 });
  assert.equal(d.questions[d.index].field, 'depth');
  assert.equal(d.values.length, 3);
  d = advanceReply(d, '5 mm');
  assert.equal(d.index, -1);
  assert.equal(d.text, 'Sackloch auf der Platte bei X47 Y23, Ø7, 5 mm tief');
});
test('Korrektur ersetzt nur genannte Werte und lässt nichts doppelt stehen', () => {
  const d = apply(start(), 'X45 Y24', { x: 45, y: 24 });
  assert.throws(() => apply(d, 'X47 und Ø7', { x: 47, diameter: 7 }), /Korrektur/);
  const n = apply(d, 'Korrektur: X47 und Ø7', { x: 47, diameter: 7 });
  assert.deepEqual(n.values, ['X47', 'Y24', 'Ø7']);
  assert.deepEqual(d.values, ['X45', 'Y24']);
  assert.equal(n.questions[n.index].field, 'depth');
  assert.throws(() => apply(n, 'X47 und Y24', { x: 47, y: 24 }), /schon/);
});
test('Unklare Zahlen, Verneinung und falsche Modellwerte blockieren die ganze Antwort', () => {
  const d = start();
  for (const [text, v] of [
    ['X47 Y23', { x: 23, y: 47 }],
    ['X47 Y23', { x: 47 }],
    ['X47', { x: 47, y: 23 }],
    ['X47 Y23', null],
    ['X47 Y23', { x: 47, y: 23, op: 'bore' }],
    ['X47 Y99', { x: 47, y: 99 }],
    ['X47 X43 und Y23', { x: 47, y: 23 }],
    ['X47 Y23 und Ø13', { x: 47, y: 23, diameter: 13 }],
    ['X47,5 Y23', { x: 47, y: 23 }],
    ['X47 Y23 nur messen', { x: 47, y: 23 }],
    ['X47 Y23 nicht bohren', { x: 47, y: 23 }],
    ['X47 und Y23 oder Y25', { x: 47, y: 23 }],
    ['X47 Y23 in Zoll', { x: 47, y: 23 }],
    ['Y32 mit M8', { y: 32, thread: 8 }],
    ['Ø4 und 12 tief', { diameter: 4, depth: 12 }],
    ['X47 und ganz durch', { x: 47, depth: 0 }],
    ['X47 und Ø0', { x: 47, diameter: 0 }],
    ['X47 23', { x: 47, y: 23 }],
    ['X-47 Y23', { x: 47, y: 23 }],
    ['X47 und 4 bis 5 mm tief', { x: 47, depth: 5 }],
  ])
    assert.throws(() => apply(d, text, v), undefined, text);
  assert.deepEqual(d.accepted, {});
});
test('Position, Gewinde, Durchgang und Wiederholung bereits bekannter Werte', () => {
  const d = start(['y', 'thread'], 'Platte bei X16, Gewinde ins Kernloch');
  assert.equal(
    apply(d, 'X16, Y45 und M10', { x: 16, y: 45, thread: 10 }).text,
    'Platte bei X16, Gewinde ins Kernloch, Y45, M10',
  );
  assert.throws(() => apply(d, 'X32, Y45 und M10', { x: 32, y: 45, thread: 10 }));
  const q = start(['diameter', 'mode'], 'Platte bei X35 Y27, Loch');
  assert.equal(apply(q, 'Ø6 und durch', { diameter: 6, depth: 0 }).text, 'Platte bei X35 Y27, Loch, Ø6, durchgehend');
  assert.equal(apply(q, '5 tief und Ø6', { depth: 5, diameter: 6 }).text, 'Platte bei X35 Y27, Loch, Ø6, 5 mm tief');
  const extra = apply(start(['depth'], 'Sackloch Ø6 in die Platte'), 'X35 und 4 mm tief', { x: 35, depth: 4 });
  assert.equal(extra.questions[extra.index].field, 'y');
  assert.throws(() =>
    apply(start(['depth'], 'Sackloch Ø6 mittig in die Platte'), 'X35 und 4 mm tief', { x: 35, depth: 4 }),
  );
});
test('Prüffälle mit plausibler Feldausgabe und gültiger Einzelpfad', () => {
  const cases = JSON.parse(readFileSync(new URL('./reply.json', import.meta.url), 'utf8'));
  for (const [t, v] of cases) {
    if (v) assert.deepEqual(verifyValues(t, JSON.stringify(v)), v);
    else assert.throws(() => verifyValues(t, JSON.stringify({ x: 35, y: 24 })));
  }
  assert.ok(bareReply('5 mm tief', 'depth'));
  assert.ok(!bareReply('5 mm tief', 'x'));
  assert.ok(!bareReply('X42 Y29', 'x'));
  assert.ok(!bareReply('M8', 'x'));
});

test('English combined replies, explicit correction and remaining fields', () => {
  const first = { ...start(undefined, 'Make an off-center blind hole in the plate.'), language: 'en' };
  const one = apply(first, 'X45, Y23 and a diameter of 7 mm.', { x: 45, y: 23, diameter: 7 });
  assert.equal(one.questions[one.index].field, 'depth');
  assert.throws(() => apply(one, 'X47', { x: 47 }), /Correction/);
  const two = apply(one, 'Correction, use X47.', { x: 47 });
  assert.deepEqual(two.values, ['X47', 'Y23', 'Ø7']);
  assert.throws(() => advanceReply(two, '11 mm'), /between/);
  const last = advanceReply(two, '5 mm');
  assert.equal(last.index, -1);
  assert.equal(last.text, 'Drill Ø7 in the plate at X47 Y23, 5 mm deep.');
  assert.ok(bareReply('through', 'mode'));
  assert.equal(advanceReply({ ...start(['mode'], 'Hole Ø8'), language: 'en' }, 'through').text, 'Hole Ø8, through');
});
test('Reject conflicting or unsafe replies in English before modifying any state', () => {
  const first = { ...start(undefined, 'Blind hole in the plate, position still open.'), language: 'en' };
  for (const t of [
    'Please do not use X42 and Y23',
    'X42 or X43, Y23',
    'X42 Y23 X43',
    'X42 Y23 radius 3',
    'X42.5 Y23',
    'X42 Y23 in inches',
    'Measure X42 and Y23',
    'Y42 X23',
  ]) {
    assert.throws(() => apply(first, t, { x: 42, y: 23 }), /Please/);
  }
  assert.throws(() => apply(first, 'X42 and Y23', { x: 42 }), /Please/);
  assert.deepEqual(first.accepted, {});
});

test('Never accept through and blind depth together, or a duplicate model field', () => {
  assert.throws(() => verifyValues('X35 Y28, depth 4 and through', '{"x":35,"y":28,"depth":4}', true));
  assert.throws(() => verifyValues('X35 Y28', '{"x":30,"x":35,"y":28}', true));
});

test('Nachträge akzeptieren nur eindeutige und übereinstimmende Werte', () => {
  const values = { x: 46, y: 27, diameter: 6 };
  const entry = 'Mein Nachtrag für das Loch, X46 Y27 und Ø6.';
  const next = apply(start(), entry, values);
  assert.equal(next.questions[next.index].field, 'depth');
  assert.equal(advanceReply(next, '5').text, 'Sackloch auf der Platte bei X46 Y27, Ø6, 5 mm tief');
  assert.deepEqual(verifyValues('Ergänzung zur Bohrung: Y27 Ø6 X46', JSON.stringify(values)), values);
  assert.throws(() => apply(start(), entry, { ...values, x: 27, y: 46 }));
  assert.throws(() => apply(start(), entry + ' Lass es für heute doch sein.', values));
  assert.throws(() => apply(start(), entry + ' Doch lieber abbrechen.', values));
  assert.throws(() => apply(start(), 'Kein Nachtrag für das Loch, X46 Y27 und Ø6.', values));
  assert.throws(() => apply(start(), 'Nachtrag zur Position, X51 Y127 und Ø7.', { x: 51, y: 127, diameter: 7 }));
  for (const text of ['Use 5 cm for the diameter and 2 mm for the depth.', 'The diameter is 6 cm, depth 3 mm.']) {
    assert.throws(() =>
      verifyValues(
        text,
        JSON.stringify(text.startsWith('Use') ? { diameter: 5, depth: 2 } : { diameter: 6, depth: 3 }),
        true,
      ),
    );
  }
});

test('Überschriften und aufgeschobene Angabe ersetzen kein Maß', () => {
  const values = { x: 31, y: 22 };
  for (const header of ['Als Ergänzung zur Bohrung ', 'Hier meine Maße für die Bohrung. ', 'Nachtrag zum Loch, ']) {
    const input = header + 'X31 und Y22. Durchmesser reiche ich später nach.';
    const next = apply(start(), input, values);
    assert.equal(next.questions[next.index].field, 'diameter');
    assert.throws(() => apply(start(), input, { ...values, diameter: 6 }));
    assert.throws(() => apply(start(), input + ' Doch nicht.', values));
  }
  assert.throws(() => apply(start(), 'X31 Y22 Ø7. Ø reiche ich später nach.', { ...values, diameter: 7 }));
  assert.throws(() => apply(start(), 'Nachtrag 4. X31 Y22', values));
  assert.throws(() => apply(start(), 'Nachtrag zum falschen Loch, X31 und Y22', values));
  assert.deepEqual(verifyValues('The bore diameter is 8 mm, depth 4 mm.', '{"diameter":8,"depth":4}', true), {
    diameter: 8,
    depth: 4,
  });
  assert.throws(() => verifyValues('The bore diameter is 8 cm, depth 4 mm.', '{"diameter":8,"depth":4}', true));
});

test('Nachgereichte Maße, widerrufene Daten und Bereichsgrenzen', () => {
  const values = { x: 39, y: 18, diameter: 7 };
  const entry = 'Noch die Maße für das Loch, X39 Y18 und Ø7.';
  const current = start();
  const next = apply(current, entry, values);
  assert.equal(next.questions[next.index].field, 'depth');
  assert.equal(advanceReply(next, '4').text, 'Sackloch auf der Platte bei X39 Y18, Ø7, 4 mm tief');
  assert.throws(() => apply(current, entry + ' Bitte doch abbrechen.', values));
  assert.throws(() => apply(current, 'Noch die Maße für das andere Loch, X39 Y18 und Ø7.', values));
  assert.throws(() => apply(current, 'Nachtrag zur Position, X51 Y127 und Ø7.', { x: 51, y: 127, diameter: 7 }));
  assert.throws(() => apply(current, 'Nachtrag zur Position, X51 Y60 und Ø7.', { x: 51, y: 60, diameter: 7 }));
  assert.deepEqual(current.accepted, {});
});
test('Englische Einheit bleibt an das genannte Maß gebunden', () => {
  const values = { diameter: 5, depth: 2 };
  const raw = JSON.stringify(values);
  for (const entry of [
    'Use 5 mm for the diameter and 2 mm for the depth.',
    'Take 2 mm as the depth and 5 mm as the diameter.',
    'For the diameter use 5 mm, for the depth use 2 mm.',
  ]) {
    assert.deepEqual(verifyValues(entry, raw, true), values);
    assert.throws(() => verifyValues(entry.replace('5 mm', '5 cm'), raw, true));
    assert.throws(() => verifyValues(entry.replace('2 mm', '2 cm'), raw, true));
    assert.throws(() => verifyValues(entry, '{"diameter":2,"depth":5}', true));
    assert.throws(() => verifyValues(entry + ' Cancel that.', raw, true));
  }
  assert.throws(() => verifyValues('Use 5 cm for the diameter and 2 mm for the depth.', 'null', true));
});

test('Einleitung eines Nachtrags bleibt an einen eindeutigen Maßsatz gebunden', () => {
  const values = { x: 22, y: 24, diameter: 6 };
  for (const intro of ['Die Daten fürs Loch sind', 'Bei den Maßen ergänze ich', 'Für die Bohrung noch']) {
    const text = intro + ' X22 Y24, Durchmesser 6.';
    assert.equal(apply(start(), text, values).values.length, 3);
    assert.throws(() => apply(start(), text + ' Stopp!', values));
    assert.throws(() => apply(start(), text.replace('Y24', 'Y124'), { ...values, y: 124 }));
    assert.throws(() => apply(start(), text.replace('Y24', 'Y61'), { ...values, y: 61 }));
    assert.throws(() => apply(start(), text.replace('X22', 'X81'), { ...values, x: 81 }));
    assert.throws(() => apply(start(), text.replace('X22', 'X12 X22'), values));
    assert.throws(() => apply(start(), 'Vielleicht ' + text, values));
  }
});

test('Positionsangaben mit kurzem Bezug und Bestätigung prüfen', () => {
  const values = { x: 34, y: 19, diameter: 6 };
  for (const intro of [
    'Bitte nimm zu dem Loch noch',
    'Für die Bohrung brauche ich',
    'Zur Bohrung',
    'Zur Position noch',
    'Für das Loch',
  ]) {
    const text = intro + ' X34 Y19 und Ø6 bitte übernehmen.';
    assert.equal(apply(start(), text, values).values.length, 3);
    assert.throws(() => apply(start(), text.replace('bitte', 'bitte nicht'), values));
    assert.throws(() => apply(start(), text.replace('X34', 'X80'), { ...values, x: 80 }));
    assert.throws(() => apply(start(), text.replace('Y19', 'Y60'), { ...values, y: 60 }));
    assert.throws(() => apply(start(), text.replace('Y19', 'Y121'), { ...values, y: 121 }));
    assert.throws(() => apply(start(), text.replace('X34', 'nicht X34'), values));
    assert.throws(() => apply(start(), text.replace('X34', 'im zweiten Bauteil X34'), values));
  }
});

test('Sechs Einleitungen akzeptieren die 18 Nachträge und lassen die Tiefe offen', () => {
  const cases = [
    ['Das Loch bitte bei X# und Y@, Ø6.', 38, 31, 6],
    ['Das Loch kommt bei X#, Y@, mit Ø4.', 23, 25, 4],
    ['Setz das Loch bei X# und Y@, Ø7.', 61, 42, 7],
    ['Meine Angaben lauten X# Y@, Ø6.', 44, 27, 6],
    ['Ergänzend X#, Y@ und Ø5.', 55, 34, 5],
    ['Es fehlt noch X# Y@, Durchmesser 8 mm.', 26, 32, 8],
  ];
  for (const [pattern, a, b, diameter] of cases) {
    for (const [x, y] of [
      [a, b],
      [79, b],
      [a, 59],
    ]) {
      const current = start();
      const entry = pattern.replace('#', x).replace('@', y);
      const next = apply(current, entry, { x, y, diameter });
      assert.equal(next.questions[next.index].field, 'depth', entry);
      assert.equal(
        advanceReply(next, '4').text,
        'Sackloch auf der Platte bei X' + x + ' Y' + y + ', Ø' + diameter + ', 4 mm tief',
      );
      assert.deepEqual(current.accepted, {});
    }
  }
});

test('Neue Einleitungen dürfen keine Konflikte, Einheiten oder fremden Ziele verdecken', () => {
  const current = start();
  const values = { x: 38, y: 31, diameter: 6 };
  for (const head of [
    'Das Loch bitte bei',
    'Das Loch kommt bei',
    'Setz das Loch bei',
    'Meine Angaben lauten',
    'Ergänzend',
    'Es fehlt noch',
  ]) {
    const entry = head + ' X38 Y31, Ø6.';
    const full = head + ' Y31 und X38, Tiefe 4 mm, Durchmesser 6 mm.';
    assert.equal(apply(current, full, { ...values, depth: 4 }).index, -1);
    for (const suffix of [
      ' Nur prüfen.',
      ' Doch lieber nicht.',
      ' Bitte abbrechen.',
      ' Y32.',
      ' X38.',
      ' Im anderen Bauteil.',
      ' 4.',
      ' Vielleicht.',
    ]) {
      assert.throws(() => apply(current, entry + suffix, values));
    }
    assert.throws(() => apply(current, entry, { x: 31, y: 38, diameter: 6 }));
    assert.throws(() => apply(current, entry.replace('X38', 'X80'), { ...values, x: 80 }));
    assert.throws(() => apply(current, entry.replace('Y31', 'Y60'), { ...values, y: 60 }));
    assert.throws(() => apply(current, full.replace('4 mm', '4 cm'), { ...values, depth: 4 }));
    assert.throws(() => apply(current, entry.replace('X38', 'nicht X38'), values));
    assert.throws(() => apply(current, 'Auf dem anderen Teil ' + entry, values));
    assert.throws(() => apply(current, entry.replace('Ø6', 'Ø6 oder Ø8'), values));
  }
  for (const other of [
    'Das andere Loch bitte bei',
    'Das Loch bitte nicht bei',
    'Setz das Loch im Deckel bei',
    'Nicht das Loch bei',
    'Es fehlt noch ein zweites Loch bei',
  ]) {
    assert.throws(() => apply(current, other + ' X38 Y31, Ø6.', values));
  }
  assert.deepEqual(current.accepted, {});
});

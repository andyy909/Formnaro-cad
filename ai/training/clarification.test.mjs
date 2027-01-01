import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completeQuestion, finishDialog } from '../../src/cad-ai-clarification.js';
test('Explizite Einzelantworten hängen nur das genannte Maß an', () => {
  const t = 'Platte X30 Y20';
  for (const [k, v, end] of [
    ['diameter', 'Ø5', 'Ø5'],
    ['depth', '4 mm', '4 mm tief'],
    ['mode', 'durch', 'durchgehend'],
    ['mode', '3', '3 mm tief'],
    ['x', 'X31', 'X31'],
    ['y', '21 mm', 'Y21'],
    ['thread', 'M6', 'M6'],
  ]) {
    assert.equal(completeQuestion(t + '.', k, v), t + ', ' + end);
  }
});
test('Keine stillen Korrekturen bei unklaren oder unzulässigen Angaben', () => {
  for (const [k, v] of [
    ['depth', '4 bis 5'],
    ['depth', '10'],
    ['depth', '-4'],
    ['x', '81'],
    ['y', '60'],
    ['mode', 'ja'],
    ['thread', 'M12'],
    ['diameter', '0'],
    ['diameter', '14'],
    ['conflict', '5'],
    ['diameter', '5,5'],
    ['x', '12 und Ø5'],
    ['depth', ''],
  ]) {
    assert.throws(() => completeQuestion('Platte X30 Y20', k, v));
  }
  assert.throws(() => completeQuestion('x'.repeat(160), 'depth', '5'));
});

test('Bei Tiefenangabe bleiben die Maße erhalten', () => {
  assert.equal(
    completeQuestion('Platte X34 Y27, 4 mm tief bohren.', 'diameter', '6'),
    'Platte X34 Y27, 4 mm tief bohren, Ø6',
  );
});

test('Nur eine ausdrücklich freie Position durch beide Antworten ersetzen', () => {
  const t = 'Sackloch auf der Platte, freie Position, X47, Y23, Ø7, 5 mm tief';
  assert.equal(finishDialog(t, [{ field: 'x' }]), t);
  assert.equal(finishDialog(t, [{ field: 'x' }, { field: 'y' }]), 'Sackloch auf der Platte bei X47 Y23, Ø7, 5 mm tief');
});

test('Wortlaut und Maße nach der Positionsangabe bleiben erhalten', () => {
  const t = 'Bitte an einer freien Stelle ein Sackloch Ø6 bohren, X47, Y23, 5 mm tief';
  assert.equal(
    finishDialog(t, [{ field: 'x' }, { field: 'y' }]),
    'Bitte bei X47 Y23 ein Sackloch Ø6 bohren, 5 mm tief',
  );
});

test('Nur eine durch beide Antworten erledigte Maßlücke aus dem Auftrag nehmen', () => {
  const questions = [{ field: 'diameter' }, { field: 'depth' }];
  const task = 'Das Sackloch soll mittig in die Platte';
  const first = completeQuestion(task + '. Durchmesser und Tiefe fehlen noch.', 'diameter', '8');
  const full = completeQuestion(first, 'depth', '4');
  assert.equal(finishDialog(first, questions), first);
  assert.equal(finishDialog(full, questions.slice(0, 1)), full);
  assert.equal(finishDialog(full, questions), 'Sackloch mittig in der Platte, Ø8, 4 mm tief.');
  assert.equal(finishDialog(full, questions, true), full);
  assert.equal(
    finishDialog('Ein Sackloch soll zentral in die Platte, Ø5, 6 mm tief', questions),
    'Sackloch zentral in der Platte, Ø5, 6 mm tief.',
  );
  for (const extra of [' nur messen', ' und Position fehlt', ' aber nicht bohren', ' X42', ' doch abbrechen']) {
    const other = 'Ein Sackloch soll mittig in die Platte' + extra + ', Ø8, 4 mm tief';
    assert.equal(finishDialog(other, questions), other);
  }
  for (const extra of [' nur messen', ' und Position fehlt', ' aber nicht bohren', ' X42', ' doch abbrechen']) {
    const other = full.replace('noch,', 'noch' + extra + ',');
    assert.equal(finishDialog(other, questions), other);
  }
  assert.equal(
    finishDialog('Platte X31 Y22, Tiefe und Durchmesser sind noch offen, Ø6, 3 mm tief', questions),
    'Platte X31 Y22, Ø6, 3 mm tief',
  );
});

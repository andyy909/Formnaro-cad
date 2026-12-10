import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LAYOUT_DEFAULTS } from '../backend/layout-data.mjs';
import { pcToolHint } from '../src/tool-hint-texts.js';

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const MIN = 15,
  MAX = 110;

function control(data = {}, attributes = {}, lang = 'de') {
  return {
    dataset: data,
    title: attributes.title ?? '',
    getAttribute: (name) => (name in attributes ? attributes[name] : null),
    ownerDocument: { documentElement: { lang } },
  };
}

function check(text, where) {
  assert.equal(typeof text, 'string', 'kein Hinweis für ' + where);
  assert.ok(text.length >= MIN && text.length <= MAX, `${where}: ${text.length} Zeichen (${text})`);
  assert.equal(text, text.trim(), where + ': Randleerzeichen');
  assert.doesNotMatch(text, /\s{2,}/, where + ': doppelte Leerzeichen');
  assert.match(text, /^[A-ZÄÖÜ]/, where + ': beginnt nicht groß');
  assert.match(text, /\.$/, where + ': endet nicht mit Punkt');
  assert.doesNotMatch(text, /\bSie\b/, where + ': Sie-Form statt du');
}

test('every layout key has its own German hint', () => {
  const keys = Object.values(LAYOUT_DEFAULTS.zones).flat(),
    hints = new Map();
  assert.ok(keys.length > 60);
  assert.equal(new Set(keys).size, keys.length);
  for (const key of keys) {
    const hint = pcToolHint(control({ layoutKey: key }));
    check(hint, key);
    assert.doesNotMatch(hint, new RegExp('^' + key + '$'), key + ': nur der Schlüssel');
    assert.equal(hints.has(hint), false, `${key} wiederholt den Text von ${hints.get(hint)}`);
    hints.set(hint, key);
  }
  assert.equal(hints.size, keys.length);
});

test('every action button in the window has its own German hint', () => {
  const actions = new Set([...read('index.html').matchAll(/data-action="([^"]+)"/g)].map((match) => match[1]));
  assert.ok(actions.size > 40, 'nur ' + actions.size + ' Aktionen gefunden');
  for (const action of actions) {
    const hint = pcToolHint(control({ action }));
    check(hint, 'data-action="' + action + '"');
    assert.notEqual(hint, action, action + ': nur der Aktionsname');
  }
});

test('hints read the layout key that the window writes onto its tools', () => {
  assert.match(read('src/layout-ui.js'), /node\.dataset\.layoutKey = key/);
  const withAttribute = { getAttribute: (name) => (name === 'data-layout-key' ? 'undo' : null) };
  assert.equal(pcToolHint(withAttribute), pcToolHint(control({ layoutKey: 'undo' })));
  check(pcToolHint(withAttribute), 'data-layout-key="undo"');
  assert.equal(pcToolHint(control({ layoutKey: 'settings' })), pcToolHint(control({ action: 'settings' })));
});

test('hints say where the tools really work: base plane, axes, reference, pattern', () => {
  const center = pcToolHint(control({ action: 'center' }));
  check(center, 'Zur Mitte');
  assert.match(center, /Grundebene/, 'Zur Mitte arbeitet auf der Grundebene');
  assert.doesNotMatch(center, /Arbeitsebene/, 'Zur Mitte verschiebt nicht auf die Arbeitsebene');

  const mirror = pcToolHint(control({ action: 'mirror' }));
  check(mirror, 'Spiegeln');
  assert.match(mirror, /X-, Y- oder Z-Achse/, 'Spiegeln bietet nur X, Y und Z');
  assert.doesNotMatch(mirror, /Ebene/, 'Spiegeln hat keine Ebenenauswahl');

  const align = pcToolHint(control({ action: 'align' }));
  check(align, 'Ausrichten');
  assert.match(align, /Referenz/, 'Ausrichten richtet an einer Referenz aus');
  assert.match(align, /Minimum, Mitte oder Maximum/, 'Ausrichten kennt drei Bezugsarten je Achse');

  const array = pcToolHint(control({ action: 'array' }));
  check(array, 'Anordnen');
  assert.match(array, /Kreis/, 'Anordnen kennt auch ein Kreismuster');

  assert.match(pcToolHint(control({ action: 'edges' })), /Fase/, 'Kanten werden gefast, nicht angefasst');
});

test('sketch quick tools are found through their own data attribute', () => {
  const source = read('src/cad-sketch-ui.js');
  assert.match(source, /button\.dataset\.sketchQuickTool = value/);
  const start = source.indexOf('const quickSketchTools = ['),
    block = source.slice(start, source.indexOf('];', start)),
    tools = [...block.matchAll(/\['([a-z0-9]+)',\s*'([^']+)'/g)].map(([, value, label]) => ({ value, label }));
  assert.ok(tools.length >= 10, 'nur ' + tools.length + ' Skizzenwerkzeuge gefunden');
  const hints = new Set();
  for (const { value, label } of tools) {
    const hint = pcToolHint(control({ sketchQuickTool: value }));
    check(hint, 'data-sketch-quick-tool="' + value + '"');
    assert.notEqual(hint, label, value + ': nur die Beschriftung');
    assert.equal(hints.has(hint), false, value + ': Text doppelt');
    hints.add(hint);
  }
  assert.notEqual(
    pcToolHint(control({ sketchQuickTool: 'align' })),
    pcToolHint(control({ layoutKey: 'align' })),
    'Skizzenwerkzeug und Werkzeugleiste teilen sich einen Text',
  );
});

test('unknown controls fall back to title, then aria-label, else nothing', () => {
  assert.equal(pcToolHint(control({ layoutKey: 'gibt-es-nicht' }, { title: 'Titeltext' })), 'Titeltext');
  assert.equal(
    pcToolHint(control({ layoutKey: 'gibt-es-nicht' }, { 'aria-label': 'Nur Beschriftung' })),
    'Nur Beschriftung',
  );
  assert.equal(
    pcToolHint(control({ action: 'gibt-es-nicht' }, { title: 'Titeltext', 'aria-label': 'Nur Beschriftung' })),
    'Titeltext',
  );
  assert.equal(
    pcToolHint(control({ layoutKey: 'gibt-es-nicht' }, { title: '   ', 'aria-label': 'Fläche wählen' })),
    'Fläche wählen',
  );
  assert.equal(pcToolHint(control({ layoutKey: 'gibt-es-nicht' })), null);
  assert.equal(pcToolHint(control()), null);
  assert.equal(pcToolHint({}), null);
  assert.equal(pcToolHint(null), null);
  assert.equal(
    pcToolHint(control({ layoutKey: 'undo' }, { title: 'Undo (Strg+Z)' })),
    pcToolHint(control({ layoutKey: 'undo' })),
  );
});

test('the English window keeps its translated title instead of the German hint', () => {
  const german = pcToolHint(control({ layoutKey: 'undo' }));
  check(german, 'Rückgängig');
  assert.equal(pcToolHint(control({ layoutKey: 'undo' }, { title: 'Undo (Ctrl+Z)' }, 'en')), 'Undo (Ctrl+Z)');
  assert.equal(pcToolHint(control({ sketchQuickTool: 'line' }, { 'aria-label': 'Line' }, 'en')), 'Line');
  assert.equal(pcToolHint(control({ layoutKey: 'undo' }, {}, 'en')), null);
  assert.equal(pcToolHint(control({ layoutKey: 'undo' }, {}, 'de')), german);
});

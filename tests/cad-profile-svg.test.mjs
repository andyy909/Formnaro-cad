import test from 'node:test';
import assert from 'node:assert/strict';
import {DOMParser, XMLSerializer} from '@xmldom/xmldom';
import {cadProfileSvg} from '../src/cad-profile-svg.js';

const line = (start, end) => ({type: 'line', start, end});
const rectangle = (role, x, y, width, height) => ({
  role,
  entities: [
    line([x, y], [x + width, y]),
    line([x + width, y], [x + width, y + height]),
    line([x + width, y + height], [x, y + height]),
    line([x, y + height], [x, y]),
  ],
});

test('A 100 x 60 mm rectangle becomes an explicit millimetre SVG with Y pointing down', () => {
  const svg = cadProfileSvg({
    loops: [rectangle('outer', 0, 0, 100, 60)],
    bounds: {x: 0, y: 0, width: 100, height: 60},
  });
  assert.match(svg, /width="100mm"/);
  assert.match(svg, /height="60mm"/);
  assert.match(svg, /viewBox="0 0 100 60"/);
  const path = svg.match(/<path data-role="outer" d="([^"]+)" fill="none"/);
  assert.ok(path, 'outer section path is present and unfilled');
  // CAD Y up: the bottom edge (y=0) sits at SVG y=60, the top edge (y=60) at 0.
  assert.equal(path[1], 'M0 60 L100 60 L100 0 L0 0 Z');
  assert.ok(!/<circle|<ellipse|<arc/i.test(svg));
});

test('Absolute bounds only shift the output, never the measured 100 x 60 mm part', () => {
  const local = cadProfileSvg({
    loops: [rectangle('outer', 0, 0, 100, 60)],
    bounds: {x: 0, y: 0, width: 100, height: 60},
  });
  const offset = cadProfileSvg({
    loops: [rectangle('outer', 10, 20, 100, 60)],
    bounds: {x: 10, y: 20, width: 100, height: 60},
  });
  assert.equal(offset, local);
});

test('Holes stay separate unfilled section paths in the given order', () => {
  const svg = cadProfileSvg({
    loops: [rectangle('outer', 0, 0, 100, 60), rectangle('hole', 20, 20, 10, 10)],
    bounds: {x: 0, y: 0, width: 100, height: 60},
  });
  const roles = [...svg.matchAll(/data-role="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(roles, ['outer', 'hole']);
  assert.match(svg, /data-role="hole" d="M20 40 L30 40 L30 30 L20 30 Z" fill="none"/);
  assert.equal((svg.match(/fill="none"/g) ?? []).length, 2);
});

test('Decimal millimetre bounds stay exact and never use exponent notation', () => {
  const svg = cadProfileSvg({
    loops: [rectangle('outer', 0.25, -0.5, 12.5, 10.25)],
    bounds: {x: 0.25, y: -0.5, width: 12.5, height: 10.25},
  });
  assert.match(svg, /width="12.5mm"/);
  assert.match(svg, /height="10.25mm"/);
  assert.match(svg, /viewBox="0 0 12.5 10.25"/);
  assert.match(svg, /d="M0 10.25 L12.5 10.25 L12.5 0 L0 0 Z"/);
  assert.ok(!/e[+-]?\d/i.test(svg));
});

test('A generic SVG reader parses the output and sees the declared physical size', () => {
  const svg = cadProfileSvg({
    loops: [rectangle('outer', 0, 0, 100, 60), rectangle('hole', 40, 20, 20, 20)],
    bounds: {x: 0, y: 0, width: 100, height: 60},
  });
  const document = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = document.documentElement;
  assert.equal(root.tagName, 'svg');
  assert.equal(root.getAttribute('xmlns'), 'http://www.w3.org/2000/svg');
  assert.equal(root.getAttribute('width'), '100mm');
  assert.equal(root.getAttribute('height'), '60mm');
  assert.equal(root.getAttribute('viewBox'), '0 0 100 60');
  const paths = root.getElementsByTagName('path');
  assert.equal(paths.length, 2);
  for (let index = 0; index < paths.length; index += 1)
    assert.equal(paths.item(index).getAttribute('fill'), 'none');
  const serialized = new XMLSerializer().serializeToString(document);
  assert.match(serialized, /<svg[^>]+width="100mm"[^>]+height="60mm"/);
});

test('Contours must be closed and must not contain degenerate lines', () => {
  const bounds = {x: 0, y: 0, width: 100, height: 60};
  const open = rectangle('outer', 0, 0, 100, 60);
  open.entities.pop();
  assert.throws(() => cadProfileSvg({loops: [open], bounds}), /nicht geschlossen/);
  assert.throws(
    () => cadProfileSvg({loops: [{role: 'outer', entities: [line([5, 5], [5, 5])]}], bounds}),
    /keine Länge/,
  );
});

test('Unsupported circles and arcs are rejected explicitly for this ticket', () => {
  const bounds = {x: 0, y: 0, width: 100, height: 60};
  for (const type of ['circle', 'arc'])
    assert.throws(
      () => cadProfileSvg({loops: [{role: 'outer', entities: [{type, start: [0, 0], end: [1, 1]}]}], bounds}),
      (error) =>
        error.message.includes(`Nicht unterstützter Typ "${type}"`) &&
        error.message.includes('Kreise und Bögen') &&
        error.message.includes('B2'),
    );
});

test('Invalid bounds, roles, missing outers and out-of-bounds points fail clearly', () => {
  const bounds = {x: 0, y: 0, width: 100, height: 60};
  assert.throws(() => cadProfileSvg({loops: [rectangle('outer', 0, 0, 100, 60)]}), /Grenzen/);
  assert.throws(
    () => cadProfileSvg({loops: [rectangle('outer', 0, 0, 100, 60)], bounds: {...bounds, width: 0}}),
    /positive Breite/,
  );
  assert.throws(
    () => cadProfileSvg({loops: [rectangle('outer', 0, 0, 100, 60)], bounds: {...bounds, height: Number.NaN}}),
    /endliche Zahlen/,
  );
  assert.throws(() => cadProfileSvg({bounds}), /Kontur \(loops\)/);
  assert.throws(
    () => cadProfileSvg({loops: [{...rectangle('outer', 0, 0, 100, 60), role: 'edge'}], bounds}),
    /Rolle "outer" oder "hole"/,
  );
  assert.throws(
    () => cadProfileSvg({loops: [rectangle('hole', 10, 10, 10, 10)], bounds}),
    /Außenkontur/,
  );
  assert.throws(
    () => cadProfileSvg({loops: [rectangle('outer', 0, 0, 100.001, 60)], bounds}),
    /außerhalb der Grenzen/,
  );
});

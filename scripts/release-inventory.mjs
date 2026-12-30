import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { extractFile } from '@electron/asar';
import { discoverTests } from './test-discovery.mjs';
import { validateInventory } from './test-coverage.mjs';

export function compareCapabilities(previous, current) {
  const changes = {};
  for (const field of ['tools', 'operations', 'node', 'other']) {
    assert(previous[field].length > 0, 'Empty reference: ' + field);
    const now = new Set(current[field]);
    assert.equal(now.size, current[field].length, 'Duplicates: ' + field);
    const allowed = field === 'other' ? new Set([...now, ...current.node]) : now;
    const missing = previous[field].filter((id) => !allowed.has(id));
    assert.deepEqual(missing, [], 'Entfallen oder aus der CI genommen (' + field + '): ' + missing.join(', '));
    changes[field] = { count: now.size, added: current[field].filter((id) => !previous[field].includes(id)) };
  }
  for (const [id, nodes] of Object.entries(previous.examples))
    assert(current.examples[id] >= nodes, 'Beispiel fehlt oder verkleinert: ' + id);
  changes.examples = { ...current.examples };
  return changes;
}

export function releaseInventory(root, runtime, examples) {
  const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
  const packed = (name) =>
    JSON.parse(extractFile(path.join(runtime, 'resources/app.asar'), path.join('ai', name)).toString());
  const previous = read('packaging/release-baseline.json');
  const tests = read('tests/manifest.json');
  const discovered = discoverTests(root);
  validateInventory(discovered, tests);
  const operations = Object.entries(packed('OfflineCAD-KI-OpenAPI.json').paths).flatMap(([route, api]) =>
    Object.keys(api)
      .filter((m) => /^(get|post|patch|put|delete)$/i.test(m))
      .map((m) => m.toUpperCase() + ' ' + route),
  );
  const tools = packed('FORMNARO-WERKZEUGKATALOG.json').tools.map((t) => t.id);
  const changes = compareCapabilities(previous, {
    tools,
    operations,
    examples: Object.fromEntries(examples.map((e) => [e.id, e.nodes])),
    node: tests.filter((t) => t.status === 'pass').map((t) => t.file),
    other: tests.filter((t) => !['pass', 'obsolete'].includes(t.status)).map((t) => t.file),
  });
  const unselected = tests
    .filter((t) => !['pass', 'obsolete'].includes(t.status))
    .map((t) => ({
      file: t.file,
      group: t.status ?? t.kind,
      reason: t.note,
      references: discovered.find((d) => d.file === t.file).referencedBy,
    }));
  return { reference: previous.source, changes, unselected };
}

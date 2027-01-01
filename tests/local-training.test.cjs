const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { randomUUID } = require('node:crypto');
const { createTraining, score } = require('../backend/ai-training.cjs');
const { assemble } = require('../backend/ai-training-modules.cjs');

function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'formnaro-cpu-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'personal'),
    modules = path.join(home, 'modules');
  const core = randomUUID(),
    parent = randomUUID(),
    active = { through: parent };
  const adapter = (dir, id) => {
    const loc = path.join(dir, id);
    fs.mkdirSync(loc, { recursive: true });
    fs.writeFileSync(path.join(loc, 'adapter_model.safetensors'), 'test');
    fs.writeFileSync(path.join(loc, 'adapter_config.json'), JSON.stringify({ peft_type: 'LORA' }));
    return loc;
  };
  adapter(modules, core);
  adapter(modules, parent);
  const create = () =>
    createTraining(root, home, home, {
      modules,
      python: process.execPath,
      base: home,
      stack: { core, active },
      parent,
      ready: () => true,
    });
  return { root, core, parent, create, modules, adapter };
}
test('Bundled CPU adapters are available without training histories or profile copies', (t) => {
  const { root, core, parent, create } = setup(t);
  const lab = create(),
    s = lab.api({ action: 'state' });
  assert.equal(s.portable, true);
  assert.equal(s.bundledCore, core);
  assert.equal(s.bundledParent, parent);
  assert.deepEqual(fs.readdirSync(root), []);
  assert.deepEqual(
    assemble(parent, new Map(s.records.map((r) => [r.id, r])), () => true),
    { core, active: { through: parent } },
  );
  assert.throws(() => lab.api({ action: 'details', id: core }));
  assert.throws(() =>
    lab.api({ action: 'start', mode: 'train', count: 3, epochs: 1, parent: core, repeat: 1, name: 'Test' }),
  );
  assert.throws(() => lab.variant('../unknown'));
});
test('Personal examples and saved core survive restart, original remains selectable', (t) => {
  const { root, core, create, modules, adapter } = setup(t);
  const rows = [{ text: 'Montageklotz 88 x 40 x 12', type: 'box', size: [88, 40, 12] }];
  create().api({ action: 'save', rows });
  const id = randomUUID(),
    dir = adapter(root, id);
  for (const [name, content] of Object.entries({
    after: [],
    before: [],
    stats: { gpu: 'CPU' },
    record: {
      id,
      parent: core,
      mode: 'train',
      name: 'Mein Modell',
      version: 1,
      start: 1,
      after: score([]),
      before: score([]),
      bytes: 4,
      stats: { gpu: 'CPU' },
    },
  }))
    fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(content));
  const reopened = create();
  assert.deepEqual(reopened.api({ action: 'examples' }), rows);
  assert.deepEqual(reopened.variant(id), { core: id, active: {} });
  assert.equal(reopened.api({ action: 'state' }).records.length, 3);
  assert.equal(fs.readFileSync(path.join(modules, core, 'adapter_model.safetensors'), 'utf8'), 'test');
});

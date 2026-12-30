import test from 'node:test';
import assert from 'node:assert/strict';
import { create, createController, testNativeAssembly } from './cad-machine-fixture.mjs';
import { compileCadJointMotion } from '../src/cad-joints-data.js';
import { cadRecipeForShape } from '../src/cad-form-controls.js';
import { nutRotation } from '../src/cad-machine-parts-transmission.js';
import { expandMachineParts, machinePartsCatalog, machinePartsSchema } from '../src/cad-machine-parts.js';

test('All catalog examples expand to bounded native commands with unambiguous aliases', () => {
  assert.equal(Object.keys(machinePartsCatalog).length, 10);
  assert.deepEqual(Object.keys(machinePartsCatalog), machinePartsSchema.properties.type.enum);
  for (const { example } of Object.values(machinePartsCatalog)) {
    const commands = expandMachineParts(example);
    assert(commands.length <= 200);
    assert(commands.every((c) => ['create', 'group', 'joint'].includes(c.op)));
    for (const c of commands) if (c.op === 'create') assert.doesNotThrow(() => cadRecipeForShape(c.type, c));
    const aliases = commands.map((c) => c.as).filter(Boolean);
    assert.equal(aliases.length, new Set(aliases).size);
    assert(aliases.includes(example.as));
  }
});
test('Sub-degree thread offsets and handedness are respected along all axes', () => {
  for (const hand of ['right', 'left'])
    for (const axis of ['X', 'Y', 'Z']) {
      const c = expandMachineParts(
        create('screwDrive', { hand, starts: 2, pitch: 3, length: 51.25, nutLength: 11 }, axis),
      );
      const sign = hand === 'right' ? 1 : -1;
      const drive = c.find((o) => o.action === 'drive-create').drive;
      assert.equal(drive.direction, -sign);
      assert.deepEqual(
        c.find((o) => o.joint?.kind === 'prismatic').joint.axis.map((v) => Math.round(Math.abs(v))),
        ['X', 'Y', 'Z'].map((k) => Number(k === axis)),
      );
      const theta = nutRotation(20.125, 3, 2, hand)[2];
      assert(Math.abs((20.125 - (sign * theta * 6) / 360) / 3 - 7) < 1e-8);
    }
});
test('Invalid dimensions and unknown fields are rejected before creating geometry', () => {
  for (const bad of [
    create('constructor'),
    create('shaft', { keyDepth: 18 }),
    create('shaft', { jornual: 16 }),
    create('bearing', { rollers: 8.5 }),
    create('linearGuide', { length: 31, carriage: 40 }),
    create('shaft', { length: NaN }),
    create('gearPair', { boreB: 100 }),
    create('cable', { links: 99 }),
    create('bearing', {}, 'U'),
    { ...create('shaft'), as: '123' },
    { ...create('bearing'), parentId: '  ' },
    { ...create('shaft'), pos: [1, 2] },
  ])
    assert.throws(() => expandMachineParts(bad), { code: 'MACHINE_PART_INVALID' });
});

test('A complete linear guide can be mounted to a carrier alias and follows its motion', async () => {
  const cad = createController();
  try {
    const commands = [
      { op: 'create', type: 'box', as: 'base', size: [10, 10, 10], pos: [0, -20, 0] },
      { op: 'create', type: 'box', as: 'carrier', size: [10, 10, 10], pos: [0, -10, 0] },
      {
        op: 'joint',
        action: 'create',
        joint: {
          id: 'slide',
          kind: 'prismatic',
          parentId: '$base',
          childId: '$carrier',
          axis: [1, 0, 0],
          origin: [0, 0, 0],
          limits: { min: -20, max: 20 },
        },
      },
      ...expandMachineParts({ ...create('linearGuide'), parentId: '$carrier' }),
    ];
    const preview = await cad.preview({ kind: 'batch', commands }, { intermediateDisplay: 'final' });
    const motion = compileCadJointMotion(preview.project).preview([
      { jointId: 'slide', value: 5 },
      { jointId: 'test_travel', value: 7 },
    ]);
    const shift = (key) => motion.placements.find((p) => p.rootId === preview.aliases[key]).delta.slice(12, 15);
    assert.deepEqual(shift('test'), [5, 0, 0]);
    assert.deepEqual(shift('test_slide'), [5, 0, 7]);
  } finally {
    cad.dispose();
  }
});

// Keep expensive native geometry in separate files under the per-file CI limit.
for (const type of Object.keys(machinePartsCatalog)) {
  if (!['screwDrive', 'boltedJoint', 'gearPair', 'driveUnit'].includes(type)) testNativeAssembly(type);
}

test('Purchased variants preserve separate torque categories, source records and distinct orders', async () => {
  const { purchaseCatalog, catalogInfo, catalogSearch } = await import('../src/cad-purchase-catalog.js');
  assert.equal(new Set(purchaseCatalog.map((n) => n.id)).size, 17);
  for (const category of ['motor', 'bearing', 'gear', 'actuator']) {
    const rows = catalogSearch({ category });
    assert.equal(rows.length, category === 'actuator' ? 7 : 3);
    assert(rows.every((p) => p.source.startsWith('https://') && p.length > 0 && p.massG > 0 && p.bore < p.diameter));
  }
  assert.equal(catalogSearch({ query: 'harmonic drive', ratio: 100, minBore: 32 })[0].massG, 4300);
  assert.equal(catalogSearch({ minContinuousNm: 2 }).length, 0);
  assert.equal(catalogSearch({ minPeakNm: 130 }).length, 5);
  assert.equal(catalogSearch({ minStallNm: 100 })[0].ratio, 160);
  assert.throws(() => catalogSearch({ minBore: NaN }));
  assert.throws(() => catalogInfo('toString'));
});

test('All sixteen purchase envelopes are native, movable, collision checked and counted once in the BOM', async () => {
  const { purchaseCatalog: allParts, catalogTag } = await import('../src/cad-purchase-catalog.js');
  const { createPartPropertiesService } = await import('../src/cad-part-properties-service.js');
  const { partsCsv } = await import('../src/cad-part-properties.js');
  const { connectionPorts } = await import('../src/cad-connection-ports.js');
  const c = createController();
  try {
    const purchaseCatalog = allParts.filter((item) => item.quality === 'Maßmodell');
    const commands = purchaseCatalog.map(({ id }, i) => ({
      op: 'catalog_insert',
      id,
      as: 'purchase' + i,
      pos: [i * 220, 0, 50],
      axis: [0, 1, 0],
    }));
    const before = c.serialize();
    await c.execute({ kind: 'batch', commands });
    const p = c.snapshot(),
      after = c.serialize();
    assert.equal(p.nodes.length, 39);
    const base = p.nodes[0],
      drive = p.joints.joints.find((j) => j.kind === 'revolute');
    assert.equal(base.children.length, 9);
    assert.equal(catalogTag(base).item.massG, 4300);
    assert.equal(connectionPorts(p, base.id).filter((k) => k.name.includes('Loch')).length, 8);
    const motorBody = p.nodes[1];
    const outlet = connectionPorts(p, motorBody.id).find((k) => k.kind === 'wire');
    assert.deepEqual(outlet.axis, motorBody.transform.slice(4, 7));
    assert.deepEqual(outlet.local, [0, 61, -28]);
    assert.deepEqual(compileCadJointMotion(p).preview([{ jointId: drive.id, value: 60 }]).affectedIds, [drive.childId]);
    const summary = await createPartPropertiesService(c).measure();
    assert.equal(summary.totalCount, 16);
    assert.equal(
      summary.knownMassG,
      purchaseCatalog.reduce((n, r) => n + r.massG, 0),
    );
    assert.equal(summary.rows[0].centerMm, null);
    assert.match(partsCsv(summary), /Harmonic Drive/);
    await assert.rejects(c.execute({ kind: 'batch', commands: [commands[0]] }), /Kollision/);
    await assert.rejects(
      c.execute({ kind: 'batch', commands: [{ op: 'catalog_replace', id: 'RU66', target: base.id }] }),
      /Schnittstelle/,
    );
    assert(c.serialize() === after);
    await c.execute({
      kind: 'batch',
      commands: [{ op: 'catalog_replace', id: purchaseCatalog[1].id, target: base.id }],
    });
    assert.deepEqual(c.snapshot().joints, p.joints);
    assert.equal(catalogTag(c.snapshot().nodes[0]).item.ratio, 100);
    c.undo();
    assert(c.serialize() === after);
    c.undo();
    assert(c.serialize() === before);
    await c.open(after);
    assert.equal((await createPartPropertiesService(c).measure()).totalCount, 16);
    const { catalogGeometryMatches } = await import('../src/cad-purchase-catalog.js');
    const altered = structuredClone(c.snapshot().nodes[0]);
    altered.children[0].recipe.params.wall -= 1;
    assert(!catalogGeometryMatches(altered));
  } finally {
    c.dispose();
  }
});

test('Local STEP is checked against envelope and remains independent of the catalog file after save', async () => {
  const { loadCadKernel } = await import('../src/cad-kernel-loader.js');
  const { exportCadStep } = await import('../src/cad-step-io.js');
  const { buildCadRecipe } = await import('../src/cad-recipes.js');
  const { catalogTag } = await import('../src/cad-purchase-catalog.js');
  const oc = await loadCadKernel({ print() {}, printErr() {} });
  const shape = buildCadRecipe(oc, { type: 'tube', size: [70, 70, 12], params: { wall: 25 } });
  const c = createController();
  try {
    const bytes = exportCadStep(oc, [{ name: 'Synthetic fixture', shape }]);
    const op = { kind: 'catalogStep', bytes, id: 'RU42', pos: [45, 0, 0] };
    await assert.rejects(c.execute({ ...op, id: 'RU85' }), /Abmessungen/);
    await c.execute(op);
    const stored = c.serialize();
    bytes.fill(0);
    await c.open(stored);
    const p = c.snapshot();
    assert.equal(catalogTag(p.nodes[0]).source, 'step');
    const { createPartPropertiesService } = await import('../src/cad-part-properties-service.js');
    assert.equal((await createPartPropertiesService(c).measure()).knownMassG, 290);
    assert.equal(p.joints?.joints.length ?? 0, 0);
    assert.equal(p.nodes[0].transform[12], 45);
    assert.match(p.nodes[0].metadata.notes, /nicht verifiziert/);
  } finally {
    c.dispose();
    shape.delete();
  }
});

test('Catalog exposes only manufacturer portals and the exact supported download', async () => {
  const { purchaseCatalog, originalStep, catalogInfo } = await import('../src/cad-purchase-catalog.js');
  const { purchaseRequest } = await import('../backend/purchase-download.cjs');
  const { default: sources } = await import('../backend/purchase-sources.json', { with: { type: 'json' } });
  const portals = [];
  for (const item of purchaseCatalog) {
    await purchaseRequest(
      { provider: item.provider, id: item.id, action: 'portal', url: 'https://invalid.invalid' },
      { openPortal: (url) => portals.push(url) },
    );
    assert.equal(portals.at(-1), item.cad);
    assert.equal(new URL(item.cad).protocol, 'https:');
  }
  assert.equal(new Set(portals).size, 6);
  assert.equal(new URL(catalogInfo('TBM2G-07608').cad).hostname, 'www.kollmorgen.com');
  assert.equal(purchaseCatalog.filter((i) => i.downloadBytes).length, 1);
  assert.equal(catalogInfo('Pololu-4745').quality, 'Datenblatt');
  const item = catalogInfo('Pololu-4745'),
    request = { provider: item.provider, id: item.id, action: 'download' };
  assert(originalStep(item, sources.pololu.direct.stepSHA256));
  assert(!originalStep(item, 'unknown'));
  await assert.rejects(purchaseRequest({ ...request, provider: 'constructor' }), /Unbekannte/);
  await assert.rejects(purchaseRequest({ ...request, id: 'RU42' }), /Herstellerportal/);
  for (const body of [new Uint8Array(0), new Uint8Array(item.downloadBytes), new Uint8Array(item.downloadBytes + 1)]) {
    await assert.rejects(
      purchaseRequest(request, {
        fetchFile: async (url, settings) => {
          assert.equal(url, sources.pololu.direct.url);
          assert.equal(settings.redirect, 'error');
          return new Response(body);
        },
      }),
      /Download|Hersteller/,
    );
  }
  await assert.rejects(
    purchaseRequest(request, { fetchFile: async () => new Response('no', { status: 403 }) }),
    /Herstellerdatei/,
  );
  await assert.rejects(
    purchaseRequest(request, {
      fetchFile: async () => {
        throw Error('offline');
      },
    }),
    /offline/,
  );
});
test('Ten thousand catalog records remain searchable offline', async (t) => {
  const { purchaseCatalog, catalogSearch } = await import('../src/cad-purchase-catalog.js');
  const rows = Array.from({ length: 10000 }, (_, i) => ({
    ...purchaseCatalog[i % purchaseCatalog.length],
    id: 'part-' + i,
  }));
  const start = performance.now();
  assert.equal(catalogSearch({}, rows).length, 10000);
  assert.equal(catalogSearch({ query: 'part-9999' }, rows).length, 1);
  assert.equal(catalogSearch({ category: 'actuator', ratio: 100, minBore: 32 }, rows).length, 589);
  t.diagnostic('3 searches on 10000 records in ' + (performance.now() - start).toFixed(1) + ' ms');
});

test('Offline library pages show exact sources, complete variants and digest-bound checks', async (t) => {
  const { libraryCatalog, catalogPage, catalogInfo, catalogSearch } = await import('../src/cad-purchase-catalog.js');
  const rows = libraryCatalog();
  assert.equal(new Set(rows.map((i) => i.id)).size, rows.length);
  assert(rows.length > 19000);
  assert(catalogPage({ source: 'step' }).total >= 16000);
  assert(catalogPage({ source: 'freecad' }).total >= 2900);
  const page = catalogPage({ limit: 40 });
  assert.equal(page.items.length, 40);
  assert.equal(page.nextOffset, 40);
  const next = catalogPage({ offset: page.nextOffset, limit: 40 });
  assert(!next.items.some((i) => page.items.includes(i)));
  assert.throws(() => catalogPage({ limit: 101 }));
  assert.throws(() => catalogPage({ source: 'http' }));
  const gears = catalogPage({ section: 'robot', category: 'gear', minBore: 32 }).items;
  assert(gears.some((i) => i.path === 'leaderdrive_lcs_i_series_lcs_32_xxx_pl_i'));
  assert(
    gears.every(
      (i) => i.inspection.clearanceMm >= 32 && i.inspection.checksum === i.checksum && i.inspection.solids > 0,
    ),
  );
  const { id } = gears[0];
  const { availability } = await import('../src/cad-purchase-storage.js');
  const stale = { sourceHash: 'older', inspection: { clearanceMm: 0 } };
  const entry = availability(gears[0], stale);
  assert.equal(entry.libraryMatch, false);
  assert.equal(entry.inspection, undefined);
  assert(catalogPage({ section: 'robot', minBore: 32 }, new Map([[id, stale]])).items.some((i) => i.id === id));
  assert.equal(catalogPage({ section: 'favorites' }, new Map(), new Set([id])).items[0].id, id);
  assert.equal(catalogPage({ section: 'local' }, new Map([[id, {}]])).items[0].id, id);
  assert.equal(catalogPage({ section: 'robot', manufacturer: 'mosrac' }).total, 3);
  assert.match(catalogInfo('fc-6445cc0b95f64695').reference, /CC BY/);
  // Empty upstream placeholders must stay searchable without offering a download.
  for (const row of rows.filter((part) => part.provider === 'freecad' && part.downloadBytes === 0)) {
    assert.equal(availability(catalogInfo(row.id)).acquisition, 'portal');
  }
  const large = Array.from({ length: 20000 }, (_, i) => rows[i % rows.length]);
  const start = performance.now();
  assert.equal(catalogSearch({}, large).length, 20000);
  assert(catalogSearch({ query: 'Leaderdrive', minBore: 32 }, large).length > 0);
  assert(catalogSearch({ category: 'bearing' }, large).length > 50);
  t.diagnostic('3 searches on 20000 records in ' + (performance.now() - start).toFixed(1) + ' ms');
});
test('Community downloads use approved locations, reject a wrong source, modified and interrupted payloads', async () => {
  const { purchaseRequest } = await import('../backend/purchase-download.cjs');
  const { catalogInfo } = await import('../src/cad-purchase-catalog.js');
  for (const id of ['sp-be90dbd77a5c6cd4', 'fc-6445cc0b95f64695']) {
    const item = catalogInfo(id),
      args = { action: 'download', provider: item.provider, id, url: 'https://invalid.invalid' };
    await assert.rejects(purchaseRequest({ ...args, provider: 'mosrac' }), /Unbekannte/);
    await assert.rejects(
      purchaseRequest(args, {
        fetchFile: async (url) => {
          assert(['media.githubusercontent.com', 'raw.githubusercontent.com'].includes(new URL(url).hostname));
          return new Response(new Uint8Array(item.downloadBytes));
        },
      }),
      /Suchindex/,
    );
    await assert.rejects(
      purchaseRequest(args, { fetchFile: async () => new Response(new Uint8Array(80)) }),
      /unvollständig/,
    );
  }
});

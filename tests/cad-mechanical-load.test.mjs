import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { inspectLoad } from '../src/cad-mechanical-load.js';
import { createCadController } from '../src/cad-controller.js';
import { createCadAutomationAccess } from '../src/cad-automation-access.js';

const near = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-10 * Math.max(1, Math.abs(expected)), actual + ' != ' + expected);
const part = (id, type, size, params = {}) => ({
  id,
  name: id,
  source: 'native',
  kind: 'cad',
  solid: true,
  transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  recipe: { type, size, params },
});
function fixture() {
  return {
    layers: [],
    folders: [],
    nodes: [
      // The creation box may differ from the actual thread parameters.
      part('spindle', 'thread', [8, 8, 16], {
        kind: 'external',
        profile: 'trapezoid',
        pitch: 8,
        diameter: 16,
        length: 406,
        starts: 1,
        clearance: 0,
      }),
      part('bar', 'cylinder', [20, 20, 500]),
      part('hollow', 'tube', [24, 24, 300], { wall: 4 }),
    ],
  };
}
const common = { youngModulusMPa: 210000, yieldStrengthMPa: 235, support: 'pinned-pinned' };
const screw = { ...common, targetId: 'spindle', loadCase: 'screw', axialForceN: 1000, efficiency: 0.35, spanMm: 300 };
const shaft = { ...common, targetId: 'bar', loadCase: 'shaft', transverseForceN: 1000, torqueNm: 20, spanMm: 500 };

test('analysis reads solid and hollow native sections without mutating the confirmed revision', async () => {
  const controller = createCadController({
    createWorker() {
      const worker = new Worker(new URL('./fixtures/cad-node-worker.mjs', import.meta.url));
      const host = { postMessage: (v) => worker.postMessage(v), terminate: () => worker.terminate() };
      worker.on('message', (data) => host.onmessage?.({ data }));
      worker.on('error', (error) => host.onerror?.(error));
      return host;
    },
  });
  try {
    const access = createCadAutomationAccess({ controller, getLivePreviewEnabled: () => false });
    const preview = await access.preview({
      revision: controller.revision(),
      commands: [
        { op: 'create', type: 'cylinder', size: [20, 20, 500], pos: [0, 0, 0], as: 'bar' },
        { op: 'create', type: 'tube', size: [24, 24, 300], params: { wall: 4 }, pos: [90, 0, 0], as: 'tube' },
      ],
    });
    controller.apply({ previewId: preview.previewId, revision: controller.revision() });
    const revision = controller.revision();
    const queries = [
      { ...shaft, targetId: preview.aliases.bar },
      { ...shaft, targetId: preview.aliases.tube, spanMm: 300 },
    ].map((options, i) => ({ id: 'check' + i, engine: 'app', kind: 'check_load', options }));
    const { results } = await access.dispatch('analysis', { revision, queries });
    near(results[0].value.geometry.outerDiameterMm, 20);
    near(results[0].value.results.bendingStressMPa, 159.15494309189535);
    near(results[1].value.geometry.innerDiameterMm, 16);
    assert.equal(controller.revision(), revision);
  } finally {
    controller.dispose();
  }
});

test('drive torque matches the two worked THK examples with the same 14.7 N load and 10 mm lead', () => {
  // THK, Features and Types, Examples of Calculating Driving Torque.
  const project = fixture();
  Object.assign(project.nodes[0].recipe.params, { pitch: 5, starts: 2, diameter: 33 });
  for (const [efficiency, expectedNmm] of [
    [0.96, 24],
    [0.32, 73],
  ]) {
    const r = inspectLoad(project, { ...screw, axialForceN: 14.7, efficiency });
    assert.equal(r.geometry.leadMm, 10);
    assert.equal(Math.round(r.results.torqueNm * 1000), expectedNmm);
  }
});

test('trapezoidal drive uses its actual 8 mm core and lead, not diameter or recipe box', () => {
  const project = fixture(),
    before = structuredClone(project);
  const report = inspectLoad(project, screw, () => assert.fail('read-only analytical query'));
  const { geometry: g, results: r } = report;
  assert.equal(g.coreDiameterMm, 8);
  assert.equal(g.lengthMm, 406);
  near(g.areaMm2, 50.26548245743669);
  near(g.secondMomentMm4, 201.06192982974676);
  near(r.torqueNm, 3.6378272706718935);
  near(r.axialStressMPa, -19.89436788648692);
  near(r.torsionalShearMPa, 36.186137015120636);
  near(r.vonMisesMPa, 65.75785435850331);
  near(r.lengthChangeMm, -0.028420525552124168);
  near(r.bucklingLoadN, 4630.270650924773);
  near(r.bucklingFactor, 4.630270650924773);
  near(r.yieldFactor, 3.573717577809191);
  assert.equal(r.slenderness, 150);
  assert.equal(report.passed, undefined);
  assert.match(report.summary, /Stauchung.*Keine Festigkeitsfreigabe/);
  assert.deepEqual(project, before);
});

test('thread clearance, multiple starts and an axial through bore change the section and energy conversion', () => {
  const p = fixture();
  Object.assign(p.nodes[0].recipe.params, { pitch: 4, starts: 2, clearance: 0.1, bore: 2, length: 500 });
  const { geometry: g, results: r } = inspectLoad(p, {
    ...screw,
    spanMm: 500,
    axialForceN: -1300,
    efficiency: 0.3,
    youngModulusMPa: 200000,
  });
  near(g.coreDiameterMm, 11.8);
  near(g.leadMm, 8);
  near(g.areaMm2, 106.21724761787091);
  near(g.secondMomentMm4, 950.9099092989895);
  near(r.torqueNm, 5.517371360519039);
  near(r.axialStressMPa, 12.239066904434424);
  near(r.lengthChangeMm, 0.03059766726108606);
  near(r.vonMisesMPa, 32.07363479476351);
  assert.equal(r.bucklingLoadN, null);
  assert.equal(r.bucklingFactor, null);
});

test('Euler lengths follow all four ideal support conditions and expose invalid elastic assumptions', () => {
  const p = fixture();
  for (const [support, k] of [
    ['fixed-free', 2],
    ['pinned-pinned', 1],
    ['fixed-pinned', 0.6991556596428472],
    ['fixed-fixed', 0.5],
  ]) {
    const r = inspectLoad(p, { ...screw, support });
    near(r.results.effectiveLengthFactor, k);
    near(r.results.bucklingLoadN, 4630.270650924773 / k ** 2);
    if (support === 'fixed-fixed') assert.match(r.warnings.join(' '), /Euler-Spannung/);
  }
  const high = inspectLoad(p, { ...screw, axialForceN: 10000 });
  assert.match(high.warnings.join(' '), /Knicklast/);
  assert.match(high.warnings.join(' '), /Vergleichsspannung/);
  const unknown = inspectLoad(p, { ...screw, yieldStrengthMPa: undefined });
  assert.equal(unknown.results.yieldFactor, null);
  assert.match(unknown.warnings.join(' '), /Ohne Streckgrenze/);
});

test('simply supported solid round shaft with a central load and a constant torque', () => {
  const { geometry: g, results: r } = inspectLoad(fixture(), shaft);
  near(g.secondMomentMm4, 7853.981633974483);
  near(g.polarMomentMm4, 15707.963267948966);
  near(r.bendingMomentNm, 125);
  near(r.shearForceN, 500);
  near(r.bendingStressMPa, 159.15494309189535);
  near(r.torsionalShearMPa, 12.732395447351626);
  near(r.transverseShearMPa, 2.1220659078919377);
  near(r.vonMisesMPa, 160.67556625718694);
  near(r.deflectionMm, 1.5789180862291206);
});

test('hollow cantilever with tip load uses the annular area and first moment', () => {
  const { geometry: g, results: r } = inspectLoad(fixture(), {
    ...shaft,
    targetId: 'hollow',
    support: 'fixed-free',
    transverseForceN: 400,
    torqueNm: 12,
    spanMm: 300,
    youngModulusMPa: 200000,
  });
  near(g.innerDiameterMm, 16);
  near(g.secondMomentMm4, 13069.025438933539);
  near(r.shearForceN, 400);
  near(r.bendingMomentNm, 120);
  near(r.bendingStressMPa, 110.18419137131217);
  near(r.torsionalShearMPa, 5.509209568565608);
  near(r.transverseShearMPa, 3.1014809423036014);
  near(r.vonMisesMPa, 110.596610248059);
  near(r.deflectionMm, 1.377302392141402);
});
test('round dimensions reflect rotation, mirror and scale, rejecting shears and oval sections', () => {
  const p = fixture(),
    spindle = p.nodes[0];
  spindle.transform = [0, -2, 0, 0, 0, 0, 2, 0, 1.5, 0, 0, 0, 32, 14, -18, 1];
  const scaled = inspectLoad(p, screw);
  near(scaled.geometry.leadMm, 12);
  near(scaled.geometry.pitchMm, 12);
  near(scaled.geometry.coreDiameterMm, 16);
  near(scaled.geometry.lengthMm, 609);
  spindle.transform[1] = -1;
  assert.throws(() => inspectLoad(p, screw), /kreisförmig/);
  spindle.transform[1] = -2;
  spindle.transform[8] = 0.5;
  spindle.transform[9] = 0.5;
  assert.throws(() => inspectLoad(p, screw), /geschertes/);
});

test('groups need an explicit substitute shaft section. Pure torsion needs no transverse force', () => {
  const p = fixture();
  p.nodes[1].source = 'group';
  assert.throws(() => inspectLoad(p, shaft), /Ersatzquerschnitt/);
  const r = inspectLoad(p, { ...shaft, outerDiameterMm: 20, transverseForceN: 0, torqueNm: -20 });
  assert.equal(r.geometry.source, 'manual');
  assert.match(r.warnings.join(' '), /Ersatzquerschnitt/);
  near(r.results.deflectionMm, 0);
  near(r.results.vonMisesMPa, Math.sqrt(3) * 12.732395447351626);
});

test('invalid inputs, missing material, cutter, hidden parts and mixed load cases fail closed', () => {
  const p = fixture();
  for (const invalid of [
    { targetId: 'missing' },
    { targetId: 'bar' },
    { support: 'toString' },
    { loadCase: 'other' },
    { axialForceN: NaN },
    { efficiency: 35 },
    { efficiency: 0 },
    { spanMm: 0 },
    { spanMm: Infinity },
    { torqueNm: 2 },
    { youngModulusMPa: undefined },
    { yieldStrengthMPa: -1 },
    { outerDiameterMm: 18 },
    { axialForceN: '1000' },
  ])
    assert.throws(() => inspectLoad(p, { ...screw, ...invalid }), { code: 'MECHANICAL_QUERY_INVALID' });
  for (const invalid of [
    { outerDiameterMm: 10, innerDiameterMm: 10 },
    { innerDiameterMm: 1 },
    { support: 'fixed-fixed' },
    { spanMm: Number.MAX_VALUE },
  ])
    assert.throws(() => inspectLoad(p, { ...shaft, ...invalid }), { code: 'MECHANICAL_QUERY_INVALID' });
  p.nodes[0].recipe.params.kind = 'cutter';
  assert.throws(() => inspectLoad(p, screw), /Außengewinde/);
  p.nodes[1].hidden = true;
  assert.throws(() => inspectLoad(p, shaft), /sichtbares Materialteil/);
  assert.throws(() => inspectLoad(p, shaft, undefined, AbortSignal.abort()), { code: 'ABORTED' });
});

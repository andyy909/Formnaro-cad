// Opt-in catalog maintenance. No downloaded CAD data is retained.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { purchaseRequest } from '../backend/purchase-download.cjs';
import { libraryIndex } from '../backend/purchase-library.mjs';
import { loadCadKernel } from '../src/cad-kernel-loader.js';
import { createCadProject, validateCadProject, serializeCadProject } from '../src/cad-project.js';
import { createCadService } from '../src/cad-service.js';
import { createCadCommandRouter } from '../src/cad-command-router.js';
import { createPartPropertiesService } from '../src/cad-part-properties-service.js';

const args = process.argv.slice(2);
if (!args.includes('--network') || args.some((arg) => !['--network', '--write'].includes(arg))) {
  throw Error('Usage: node scripts/verify-purchase-library.mjs --network [--write]');
}
const paths = new Set([
  'cubemars_ri100_kv105_with_hall',
  'cubemars_ri100_kv105_without_hall',
  'bearing_6803_2rs',
  'robstride_06',
  'Mechanical Parts/Bearings/608ZZ_Ball_Bearing.step',
]);
const samples = [...libraryIndex(gunzipSync).values()]
  .filter(
    (i) =>
      i.provider === 'mosrac' ||
      paths.has(i.path) ||
      /^leaderdrive_lcs_i_series_lcs_(25|32)_xxx_(c_i|c_ii|pl_i)$/.test(i.path),
  )
  .sort((a, b) => a.id.localeCompare(b.id));
assert.equal(samples.length, 14, 'Check the selection against the new index');
const target = new URL('../backend/purchase-inspections.json', import.meta.url);
const reports = {};
const oc = await loadCadKernel({ print() {}, printErr() {} });
const service = createCadService({ oc });
const router = createCadCommandRouter({ oc, service });
try {
  for (const { id, title, provider, checksum } of samples) {
    const reply = await purchaseRequest({ provider, id, action: 'download' });
    const out = await router.run(createCadProject(), {
      kind: 'catalogStep',
      bytes: new Uint8Array(reply.bytes),
      id,
      pos: [0, 0, 0],
      inspect: true,
    });
    const project = validateCadProject(JSON.parse(serializeCadProject(out.project)));
    const result = await createPartPropertiesService({ revision: () => 1, materialize: async () => project }).measure({
      grouped: true,
    });
    assert.equal(result.totalCount, 1);
    assert.equal(result.knownMassG, 0);
    const report = out.report.purchase;
    assert(report.solids > 0 && !report.partial, id);
    reports[id] = { ...report, checksum };
    console.log(title, report.solids, report.axis, report.clearanceMm);
  }
} finally {
  service.dispose();
}
// Compare what the application loads. JSON serializes signed zero as 0.
const serialized = JSON.stringify(reports, (_, value) => {
  if (typeof value === 'number') assert(Number.isFinite(value), 'Invalid measurement');
  return value;
});
if (args.includes('--write')) await writeFile(target, serialized + '\n');
else assert.deepEqual(JSON.parse(serialized), JSON.parse(await readFile(target, 'utf8')));
console.log('Verified', samples.length, 'STEP files and grouped BOMs');

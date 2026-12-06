#!/usr/bin/env node
// Compares the Intel converter matrix with the published r3 Apple Silicon
// reference. Geometry must agree; every reconstruction-route difference is
// reported and a simpler Intel fallback fails the comparison until resolved.
import fs from 'node:fs';
import path from 'node:path';

const [intelFile, referenceFile, outputFile] = process.argv.slice(2);
if (!intelFile || !referenceFile) {
  console.error('Usage: node scripts/compare-converter-matrices.mjs <intel.json> <reference.json> [output.json]');
  process.exit(2);
}
const intel = JSON.parse(fs.readFileSync(intelFile, 'utf8'));
const reference = JSON.parse(fs.readFileSync(referenceFile, 'utf8'));
const relative = (a, b) => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-12);
const stageSets = entry => new Set(entry.report?.route?.stages ?? []);
const richerStages = new Set(['manual', 'regions', 'advanced', 'features', 'layers', 'local', 'patches', 'smooth']);
const simplerStages = new Set(['exact', 'planar']);

const report = {
  ok: false,
  generatedAt: new Date().toISOString(),
  intelPackage: intel.package,
  referencePackage: reference.package,
  examples: {},
  failures: [],
  routeDifferences: [],
  simplerFallbacks: [],
  geometryDifferences: [],
};
const names = [...new Set([...Object.keys(intel.examples), ...Object.keys(reference.examples)])].sort();
for (const name of names) {
  const a = intel.examples[name], b = reference.examples[name];
  const row = report.examples[name] = {name};
  if (!a || !b) {
    report.failures.push(`${name}: missing from ${a ? 'reference' : 'Intel'} matrix`);
    row.ok = false;
    continue;
  }
  const aReport = a.report, bReport = b.report, aFree = a.freecad?.result, bFree = b.freecad?.result;
  row.intel = aReport ? {
    valid: aReport.valid, solids: aReport.solids, faces: aReport.outputFaces,
    volume: aReport.outputVolumeMm3, stages: aReport.route?.stages,
    methods: aReport.route?.methods, freecadSolids: aFree?.solids,
    freecadVolume: aFree?.volumeMm3, closed: aFree?.closed,
  } : null;
  row.reference = bReport ? {
    valid: bReport.valid, solids: bReport.solids, faces: bReport.outputFaces,
    volume: bReport.outputVolumeMm3, stages: bReport.route?.stages,
    methods: bReport.route?.methods, freecadSolids: bFree?.solids,
    freecadVolume: bFree?.volumeMm3, closed: bFree?.closed,
  } : null;
  const baseOk = Boolean(
    aReport?.valid && bReport?.valid
    && aFree?.valid && bFree?.valid
    && aFree?.closed && bFree?.closed
    && aFree?.solids === aReport?.solids
    && bFree?.solids === bReport?.solids
    && aReport?.solids === bReport?.solids
    && Math.abs((aReport?.outputVolumeMm3 ?? 0) - (bReport?.outputVolumeMm3 ?? 0))
      <= Math.max(1e-6, Math.abs(bReport?.outputVolumeMm3 ?? 0) * 1e-5)
  );
  row.geometryEqual = baseOk;
  if (!baseOk) {
    report.geometryDifferences.push(name);
    report.failures.push(`${name}: geometry, solid count, validity or volume differs`);
  }
  const aStages = stageSets(a), bStages = stageSets(b);
  const stagesEqual = aStages.size === bStages.size && [...aStages].every(stage => bStages.has(stage));
  row.routeEqual = stagesEqual && JSON.stringify(aReport?.route?.methods ?? []) === JSON.stringify(bReport?.route?.methods ?? []);
  if (!stagesEqual) {
    const missingIntel = [...bStages].filter(stage => !aStages.has(stage));
    const extraIntel = [...aStages].filter(stage => !bStages.has(stage));
    const simpler = [...bStages].some(stage => richerStages.has(stage))
      && ([...aStages].some(stage => simplerStages.has(stage))
        || (aReport?.outputFaces ?? 0) <= (bReport?.outputFaces ?? 0) * 0.5);
    const detail = {name, intelStages: [...aStages], referenceStages: [...bStages], missingIntel, extraIntel,
      intelFaces: aReport?.outputFaces, referenceFaces: bReport?.outputFaces, intelSimpler: simpler};
    report.routeDifferences.push(detail);
    if (simpler) report.simplerFallbacks.push(detail);
  }
  row.ok = baseOk && !(!stagesEqual && report.simplerFallbacks.some(item => item.name === name));
}
report.summary = {
  examples: names.length,
  geometryEqual: names.length - report.geometryDifferences.length,
  routeDifferences: report.routeDifferences.length,
  simplerFallbacks: report.simplerFallbacks.length,
};
report.ok = report.failures.length === 0 && report.simplerFallbacks.length === 0;
const text = JSON.stringify(report, null, 2) + '\n';
if (outputFile) fs.writeFileSync(path.resolve(outputFile), text);
console.log(text);
if (!report.ok) process.exitCode = 1;

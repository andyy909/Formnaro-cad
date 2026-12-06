#!/usr/bin/env node
// Runs every bundled converter example through the packaged native converter
// with the same settings the Formnaro UI uses, then imports each STEP output
// with the packaged FreeCAD. The resulting JSON is compared between Intel and
// the published r3 Apple Silicon reference.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {inspectMachO} from './macos-macho-architectures.mjs';

const [bundleDir, resultDir, ...rest] = process.argv.slice(2);
if (!bundleDir || !resultDir) {
  console.error('Usage: node scripts/macos-converter-matrix.mjs <package-dir> <result-dir> [--expected-arch x86_64]');
  process.exit(2);
}
const expectedIndex = rest.indexOf('--expected-arch');
const expectedArch = expectedIndex >= 0 ? rest[expectedIndex + 1] : 'x86_64';
const root = path.resolve(bundleDir);
const out = path.resolve(resultDir);
const resources = path.join(root, 'Formnaro.app', 'Contents', 'Resources');
const converterDir = path.join(resources, 'converter');
const converter = path.join(converterDir, 'Formnaro-Konverter');
const examplesDir = path.join(converterDir, 'examples');
const freecadCmd = path.join(resources, 'freecad', 'FreeCAD.app', 'Contents', 'Resources', 'bin', 'freecadcmd');
const buildFile = path.join(root, 'BUILD-MACOS.json');
fs.mkdirSync(out, {recursive: true});

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
const build = readJson(buildFile, {});
const report = {
  ok: false,
  generatedAt: new Date().toISOString(),
  host: {platform: process.platform, arch: process.arch, release: os.release()},
  package: {root, arch: build.arch ?? null, version: build.version ?? null, revision: build.revision ?? null},
  expectedArch,
  tools: {
    converter: {path: converter, exists: fs.existsSync(converter), executable: fs.existsSync(converter) && (fs.statSync(converter).mode & 0o111) !== 0},
    freecad: {path: freecadCmd, exists: fs.existsSync(freecadCmd), executable: fs.existsSync(freecadCmd) && (fs.statSync(freecadCmd).mode & 0o111) !== 0},
    examples: {path: examplesDir, exists: fs.existsSync(examplesDir)},
  },
  examples: {},
  failures: [],
};
const failures = report.failures;
const fail = message => { failures.push(message); };

if (!report.tools.converter.exists) fail('packaged converter is missing');
if (!report.tools.freecad.exists) fail('packaged FreeCADCmd is missing');
if (!report.tools.examples.exists) fail('packaged converter examples are missing');
if (build.arch && build.arch !== (expectedArch === 'x86_64' ? 'x64' : expectedArch)) {
  fail(`package architecture ${build.arch} does not match expected ${expectedArch}`);
}

const macho = inspectMachO(converterDir, expectedArch);
report.converterMachO = macho;
if (!macho.ok) fail(`converter Mach-O architecture check failed: ${macho.withoutExpected.slice(0, 5).map(row => row.file + ' [' + row.architectures.join(',') + ']').join('; ')}`);

const worker = path.join(out, 'freecad-import.py');
fs.writeFileSync(worker, `import json
from pathlib import Path

import FreeCAD
import Part

step = Path.cwd() / 'result.step'
target = step.with_suffix(step.suffix + '.freecad.json')
shape = Part.read(str(step))
solids = list(shape.Solids)
boxes = []
for solid in solids:
    box = solid.BoundBox
    boxes.append([[box.XMin, box.YMin, box.ZMin], [box.XMax, box.YMax, box.ZMax]])
proof = {
    'version': '.'.join(FreeCAD.Version()[:3]),
    'valid': bool(shape.isValid()),
    'solids': len(solids),
    'closed': all(solid.isClosed() for solid in solids),
    'shellsClosed': all(shell.isClosed() and shell.isValid() for shell in shape.Shells),
    'volumeMm3': float(shape.Volume),
    'faces': len(shape.Faces()),
    'edges': len(shape.Edges),
    'boundsMm': [[float(box.XMin), float(box.YMin), float(box.ZMin)],
                 [float(box.XMax), float(box.YMax), float(box.ZMax)]],
}
target.write_text(json.dumps(proof, indent=2))
`);

const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const minimalEnv = {
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR ?? '/tmp',
  LANG: process.env.LANG ?? 'de_DE.UTF-8',
  LC_ALL: process.env.LC_ALL ?? 'de_DE.UTF-8',
};
function run(command, args, options = {}) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    timeout: options.timeout ?? 600000,
    env: minimalEnv,
    cwd: options.cwd ?? out,
    maxBuffer: 64 * 1024 * 1024,
  });
}
function routeSummary(conversion) {
  const bodies = conversion.bodies ?? [];
  return {
    methods: [...new Set(bodies.map(body => body.method))],
    stages: [...new Set(bodies.map(body => body.stage))],
    bodies: bodies.map(body => ({
      method: body.method, stage: body.stage, faces: body.faces,
      volumeChangePercent: body.volume_change_percent ?? null,
      deviation: body.deviation ?? null,
    })),
    attempts: (conversion.attempts ?? []).map(attempt => ({
      method: attempt.method, accepted: attempt.accepted, reason: attempt.reason ?? null,
      stage: attempt.stage ?? null,
    })),
  };
}

function summarizeReport(conversionReport, response) {
  return {
    version: conversionReport.version,
    valid: conversionReport.valid,
    solids: conversionReport.solids,
    outputFaces: conversionReport.output_faces,
    surfaceTypes: conversionReport.surface_types,
    inputTriangles: conversionReport.input_triangles,
    inputVolumeMm3: conversionReport.input_volume_mm3,
    outputVolumeMm3: conversionReport.output_volume_mm3,
    repairedVolumeMm3: conversionReport.repaired_volume_mm3,
    deviation: conversionReport.deviation,
    stepRoundtripRelativeVolumeError: conversionReport.step_roundtrip_relative_volume_error,
    options: conversionReport.options,
    elapsedSeconds: conversionReport.elapsed_seconds,
    route: routeSummary(conversionReport),
    notes: conversionReport.notes,
    stepStatus: conversionReport.step,
    responseDeviation: response.deviation ? {
      kind: response.deviation.kind,
      unit: response.deviation.unit,
      samples: response.deviation.distances_mm?.length ?? null,
    } : null,
  };
}

const names = fs.existsSync(examplesDir)
  ? fs.readdirSync(examplesDir).filter(name => name.toLowerCase().endsWith('.stl')).sort()
  : [];
if (names.length !== 13) fail(`expected 13 converter examples, found ${names.length}`);
report.exampleNames = names;

for (const name of names) {
  const stem = name.replace(/\.stl$/i, '');
  const caseDir = path.join(out, 'cases', stem);
  fs.rmSync(caseDir, {recursive: true, force: true});
  fs.mkdirSync(caseDir, {recursive: true});
  const input = path.join(examplesDir, name);
  const inputCopy = path.join(caseDir, 'input.stl');
  fs.copyFileSync(input, inputCopy);
  fs.writeFileSync(path.join(caseDir, 'request.json'), JSON.stringify({
    version: 2,
    action: 'convert',
    options: {
      unit: 1, tolerance: 0.15, mode: 'auto', rounds: 'keep',
      repair: true, fallback: true, samples: 6000, target_faces: 500,
    },
    edits: null,
    commands: [],
  }));
  const step = path.join(caseDir, 'result.step');
  const entry = {name, inputBytes: fs.statSync(input).size, startedAt: new Date().toISOString()};
  report.examples[name] = entry;
  const conversion = run(converter, [caseDir], {cwd: caseDir});
  const response = readJson(path.join(caseDir, 'response.json'));
  entry.converter = {
    status: conversion.status,
    signal: conversion.signal,
    response: response ? {
      ok: response.ok, version: response.version, engine: response.engine,
      error: response.error ?? null, stepSha256: response.step_sha256 ?? null,
    } : null,
    stderrTail: (conversion.stderr ?? '').split('\n').slice(-30).join('\n'),
  };
  if (!response) {
    fail(`${name}: converter wrote no response.json (exit ${conversion.status})`);
    entry.ok = false;
    continue;
  }
  if (!response.ok) {
    fail(`${name}: converter reported ${response.error ?? 'failure'}`);
    entry.ok = false;
    if (response.report) entry.report = summarizeReport(response.report, response);
    continue;
  }
  if (!fs.existsSync(step)) {
    fail(`${name}: converter reported success without result.step`);
    entry.ok = false;
    continue;
  }
  const conversionReport = response.report;
  entry.report = summarizeReport(conversionReport, response);
  entry.step = {bytes: fs.statSync(step).size, sha256: response.step_sha256 ?? sha(step)};
  const imported = run(freecadCmd, [worker, step], {timeout: 600000, cwd: caseDir});
  entry.freecad = {
    status: imported.status,
    stdout: (imported.stdout ?? '').trim().split('\n').slice(-10),
    stderrTail: (imported.stderr ?? '').split('\n').slice(-20).join('\n'),
    result: readJson(step + '.freecad.json'),
  };
  const freecad = entry.freecad.result;
  entry.ok = Boolean(
    conversionReport.valid && freecad?.valid && freecad.closed && freecad.shellsClosed
    && freecad.solids === conversionReport.solids
  );
  if (!entry.ok) {
    fail(`${name}: conversion or FreeCAD import is not a valid closed solid`);
  }
  entry.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(out, 'converter-matrix.partial.json'), JSON.stringify(report, null, 2));
}

report.summary = {
  examples: names.length,
  converted: Object.values(report.examples).filter(entry => entry.report?.valid).length,
  freecadValid: Object.values(report.examples).filter(entry => entry.freecad?.result?.valid).length,
  closed: Object.values(report.examples).filter(entry => entry.freecad?.result?.closed).length,
  routeCounts: Object.values(report.examples).reduce((counts, entry) => {
    for (const stage of entry.report?.route?.stages ?? []) counts[stage] = (counts[stage] ?? 0) + 1;
    return counts;
  }, {}),
};
report.ok = failures.length === 0;
fs.writeFileSync(path.join(out, 'converter-matrix.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ok: report.ok, summary: report.summary, failures}, null, 2));
if (!report.ok) process.exitCode = 1;

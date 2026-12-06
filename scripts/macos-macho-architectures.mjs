#!/usr/bin/env node
// Reports the CPU architectures of every Mach-O file below a directory.
// Universal files are allowed as long as they contain the requested CPU.  The
// header parser avoids spawning `file`/`lipo` for tens of thousands of FreeCAD
// files, which keeps the packaged verification practical on a CI runner.
import fs from 'node:fs';
import path from 'node:path';

const CPUs = new Map([
  [7, 'i386'],
  [0x01000007, 'x86_64'],
  [12, 'arm'],
  [0x0100000c, 'arm64'],
  [0x01000012, 'arm64_32'],
  [18, 'ppc'],
  [0x01000012, 'arm64_32'],
]);
const MH_MAGIC = 0xfeedface;
const MH_MAGIC_64 = 0xfeedfacf;
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;

function thinArchitectures(buffer) {
  const magic = buffer.readUInt32LE(0);
  if (magic !== MH_MAGIC && magic !== MH_MAGIC_64) return null;
  const cpu = buffer.readUInt32LE(4);
  return [CPUs.get(cpu) ?? 'cpu-' + cpu.toString(16)];
}

function fatArchitectures(buffer) {
  const beMagic = buffer.readUInt32BE(0);
  if (beMagic !== FAT_MAGIC && beMagic !== FAT_MAGIC_64) return null;
  const fat64 = beMagic === FAT_MAGIC_64;
  const count = buffer.readUInt32BE(4);
  if (count > 32) throw Error('Implausible fat binary header');
  const entrySize = fat64 ? 32 : 20;
  if (buffer.length < 8 + count * entrySize) throw Error('Truncated fat binary header');
  const result = [];
  for (let index = 0; index < count; index++) {
    const offset = 8 + index * entrySize;
    const cpu = buffer.readUInt32BE(offset);
    result.push(CPUs.get(cpu) ?? 'cpu-' + cpu.toString(16));
  }
  return result;
}

export function machoArchitectures(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const header = Buffer.alloc(4096);
    const bytes = fs.readSync(fd, header, 0, header.length, 0);
    if (bytes < 8) return null;
    const view = header.subarray(0, bytes);
    const little = view.readUInt32LE(0);
    if (little === MH_MAGIC || little === MH_MAGIC_64) return thinArchitectures(view);
    const big = view.readUInt32BE(0);
    if (big === FAT_MAGIC || big === FAT_MAGIC_64) return fatArchitectures(view);
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function walk(root, visit) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) walk(file, visit);
    else if (entry.isFile()) visit(file);
  }
}

export function inspectMachO(root, expected = 'x86_64') {
  const report = {
    expected,
    files: 0,
    universal: 0,
    architectures: {},
    withoutExpected: [],
    byArea: {},
  };
  walk(path.resolve(root), file => {
    const architectures = machoArchitectures(file);
    if (!architectures) return;
    report.files++;
    if (architectures.length > 1) report.universal++;
    const relative = path.relative(path.resolve(root), file);
    const area = relative.startsWith('Formnaro.app/Contents/Frameworks/') ? 'electron-frameworks'
      : relative.startsWith('Formnaro.app/Contents/MacOS/') ? 'electron-main'
      : relative.includes('/Resources/freecad/') ? 'freecad'
      : relative.includes('/Resources/converter/') ? 'converter'
      : 'app-other';
    const row = report.byArea[area] ?? { files: 0, withoutExpected: 0 };
    row.files++;
    report.byArea[area] = row;
    for (const arch of architectures) {
      report.architectures[arch] = (report.architectures[arch] ?? 0) + 1;
    }
    if (!architectures.includes(expected)) {
      row.withoutExpected++;
      report.withoutExpected.push({ file: relative, architectures });
    }
  });
  report.ok = report.files > 0 && report.withoutExpected.length === 0;
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [root, expected = 'x86_64'] = process.argv.slice(2);
  if (!root) {
    console.error('Usage: node scripts/macos-macho-architectures.mjs <directory> [x86_64|arm64]');
    process.exitCode = 2;
  } else {
    const report = inspectMachO(root, expected);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  }
}

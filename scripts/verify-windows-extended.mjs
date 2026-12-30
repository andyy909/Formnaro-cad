import { releaseInventory } from './release-inventory.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { FORMNARO_VERSION, FORMNARO_BUILD_LABEL } from '../src/version.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2));
const manifest = read(path.join(root, 'packaging/examples/manifest.json')).examples;
const cards = manifest.map((e) => e.id);

export function verifyWindows({
  exe,
  version = FORMNARO_VERSION,
  revision = FORMNARO_BUILD_LABEL,
  visible = false,
  proof,
  staged = false,
  buildLabel = revision,
}) {
  exe = fs.realpathSync(exe);
  const runtime = path.dirname(exe);
  const examples = staged ? path.join(root, 'packaging/examples') : path.join(runtime, 'Projekte/Beispiele');
  const label = 'v' + version + ' · ' + buildLabel;
  const identity = { exeSha256: hash(exe), asarSha256: hash(path.join(runtime, 'resources/app.asar')) };
  const required = [
    'inventory',
    'mounts',
    'u05',
    'conflict',
    'cycles',
    'reopen',
    'atlas',
    'lathe',
    'robot',
    'vise',
    'legacy',
    'storage',
    'motion',
    'integrity',
  ];
  const results = [];
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.match(revision, /^r\d+$/);
  fs.mkdirSync(proof, { recursive: true });
  const base = fs.mkdtempSync(path.resolve(proof, 'release-'));
  console.log('Prüfbericht', base);
  const summary = () =>
    write(path.join(base, 'result.json'), {
      label,
      ...identity,
      visible,
      staged,
      results,
      ok: results.length === required.length && required.every((id) => results.some((r) => r.id === id && r.ok)),
    });
  const check = (id, test) => {
    const start = Date.now();
    console.log('Prüfe', id);
    try {
      const data = test();
      results.push({ id, ok: true, ms: Date.now() - start, data });
      console.log('PASS', id);
    } catch (error) {
      results.push({ id, ok: false, ms: Date.now() - start, error: error.message });
      console.error('FEHLER', id, error.message);
    }
    summary();
  };
  function processCheck(name, args, dir) {
    const log = fs.openSync(path.join(dir, name + '.log'), 'w');
    try {
      const result = spawnSync(process.execPath, args, {
        cwd: root,
        windowsHide: !visible,
        stdio: ['ignore', log, log],
        timeout: 2200000,
      });
      if (result.error) throw result.error;
      return result.status;
    } finally {
      fs.closeSync(log);
    }
  }
  function windowTest(id, kind, title, example) {
    check(id, () => {
      const dir = path.join(base, id);
      fs.mkdirSync(dir);
      const file = path.join(dir, 'result.json');
      const extra = kind !== 'original';
      const flags = extra ? ['--extended', ...(visible ? ['--visible'] : [])] : [];
      write(path.join(dir, 'case.json'), { kind, title, visible, label, example, cards });
      if (example) {
        const src = path.join(examples, example.file);
        assert.equal(hash(src), example.sha256, 'Abweichende Vorlage ' + example.file);
        const copy = path.join(dir, 'Projekte/Beispiele', example.file);
        fs.cpSync(src, copy);
      }
      if (kind === 'legacy') {
        for (const name of ['schraeggetriebe-6zu1.ocad', 'atlas-5.ocad', 'solid-schraubstock.ocad'])
          fs.copyFileSync(path.join(root, 'packaging/examples', name), path.join(dir, name));
      }
      if (kind === 'reopen') {
        fs.copyFileSync(
          path.join(base, 'cycles/portable-data/autosicherung-cad-v7.json'),
          path.join(dir, 'Autosicherung.ocad'),
        );
        for (const [from, filename] of [
          ['cycles', 'Zyklus-20.fnpack'],
          ['cycles', 'Stand.ocad'],
          ['conflict', 'Manuell.fnpack'],
        ])
          fs.copyFileSync(path.join(base, from, filename), path.join(dir, filename));
      }
      const code = processCheck('window', ['scripts/verify-portable.mjs', exe, '--verify-u05=' + file, ...flags], dir);
      assert(fs.existsSync(file), 'Kein Abschlussbericht, siehe ' + id + '/window.log');
      const r = read(file);
      if (!r.ok) {
        const steps = path.join(dir, extra ? 'steps.json' : 'Fortschritt.json');
        if (fs.existsSync(steps)) console.error('Letzter Schritt:', read(steps).at(-1)?.name);
        throw Error(r.error || 'Fenstertest fehlgeschlagen');
      }
      assert.equal(code, 0);
      assert(r.isolatedProfile && r.windowClosed && r.checks.length > 0);
      assert.equal(r.appVersion, version);
      for (const [k, v] of Object.entries(identity)) assert.equal(r[k], v);
      assert.deepEqual(r.external, []);
      assert.deepEqual(r.errors, []);
      if (extra) {
        assert.equal(r.checks[0].offscreen, !visible);
        if (visible) assert(r.checks[0].visible);
        if (kind === 'cycles') {
          const recovered = read(path.join(dir, 'portable-data/autosicherung-cad-v7.json'));
          assert.equal(recovered.nodes[0].name, 'Beim Schließen');
          assert.equal(read(path.join(dir, 'Stand.ocad')).nodes[0].name, 'Teil 20');
        }
        if (kind === 'conflict') {
          const f = path.join(dir, 'Daten/Paket-Autosicherung.fnpack');
          assert.deepEqual({ hash: hash(f), time: fs.statSync(f).mtimeMs }, r.checks.find((c) => c.external).external);
        }
        if (example) assert.equal(hash(path.join(dir, 'Projekte/Beispiele', example.file)), example.sha256);
      }
      return { steps: r.checks.length };
    });
  }
  check('inventory', () => {
    const report = releaseInventory(root, runtime, manifest);
    write(path.join(base, 'inventory.json'), report);
    assert.deepEqual(cards, ['atlas', 'lathe', 'robot', 'vise']);
    return report.changes;
  });
  check('mounts', () => {
    const file = path.join(examples, 'atlas-r6.fnpack');
    assert.equal(hash(file), manifest.find((e) => e.id === 'robot').sha256);
    const python = path.join(runtime, 'resources/freecad/bin/python.exe');
    const result = spawnSync(python, ['-I', '-B', path.join(root, 'scripts/verify-robot.py'), file], {
      cwd: root,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 180000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr.slice(-1000));
    const data = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
    assert(data.checkedParts === 4 && data.connectedPorts === 4 && data.intersectionChecks > 0);
    return data;
  });
  windowTest('u05', 'original', 'U05');
  windowTest('conflict', 'conflict', 'Autosicherung');
  windowTest('cycles', 'cycles', 'Bearbeitung');
  windowTest('reopen', 'reopen', 'Neustart');
  for (const entry of [...manifest].reverse()) windowTest(entry.id, 'example', entry.name, entry);
  windowTest('legacy', 'legacy', 'Kompatibilität');
  check('storage', () => {
    const file = path.join(base, 'storage.json');
    const code = processCheck(
      'storage',
      ['scripts/verify-storage-failures.mjs', file, path.join(runtime, 'resources/app.asar')],
      base,
    );
    const cases = read(file);
    const failed = cases.filter((r) => !r.ok).map((r) => r.type + ' ' + r.fault);
    assert.equal(code, 0, 'Speicherprüfung: ' + failed.join(', '));
    assert(cases.length === 8 && !failed.length);
    return { cases: cases.length };
  });
  check('motion', () => {
    const robot = manifest.find((e) => e.id === 'robot');
    const file = path.join(examples, robot.file);
    assert.equal(hash(file), robot.sha256);
    const python = path.join(runtime, 'resources/freecad/bin/python.exe');
    const code = processCheck('motion', ['scripts/verify-robot-motion.mjs', file, python, base], base);
    const summary = read(path.join(base, 'motion-summary.json'));
    assert.equal(
      code,
      0,
      summary.hits.length ? 'R6: ' + summary.hits.map((h) => h.frame + ' ' + h.text).join(', ') : 'Siehe motion.log',
    );
    assert(summary.frames === 1345 && summary.tests === 12105 && !summary.hits.length);
    return summary;
  });
  check('integrity', () => {
    assert.equal(hash(exe), identity.exeSha256);
    assert.equal(hash(path.join(runtime, 'resources/app.asar')), identity.asarSha256);
    for (const entry of manifest) assert.equal(hash(path.join(examples, entry.file)), entry.sha256);
  });
  assert(
    read(path.join(base, 'result.json')).ok,
    'Abnahme gesperrt: ' +
      results
        .filter((r) => !r.ok)
        .map((r) => r.id)
        .join(', '),
  );
  return base;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [exe, version, revision, proof, ...flags] = process.argv.slice(2);
  assert(exe && proof && flags.every((f) => f === '--visible'), 'EXE Version Revision Ausgabeordner [--visible]');
  verifyWindows({ exe, version, revision, proof, visible: flags.includes('--visible') });
}

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fork, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { extractFile } from '@electron/asar';

const script = fileURLToPath(import.meta.url);
const hook = fileURLToPath(new URL('./storage-fault.cjs', import.meta.url));
const require = createRequire(import.meta.url);
// The installed check executes the seven shipped storage modules, never a
// patched worker from the source tree. No executable or profile is copied.
const archive = process.argv[2] !== '--writer' && process.argv[3];
const folder = archive
  ? fs.mkdtempSync(path.join(os.tmpdir(), 'formnaro-storage-'))
  : process.argv[2] === '--writer'
    ? JSON.parse(process.env.FORMNARO_FAULT_TEST).folder
    : fileURLToPath(new URL('../backend/', import.meta.url));
if (archive) {
  process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 4 }));
  for (const name of [
    'program-storage-worker.cjs',
    'run-storage-worker.cjs',
    'program-storage.cjs',
    'program-data.json',
    'cad-capacity.json',
    'fnpack-store.cjs',
    'fnpack.cjs',
    'ai-task-atomic.cjs',
  ]) {
    fs.writeFileSync(path.join(folder, name), extractFile(archive, 'backend/' + name), { flag: 'wx' });
  }
}
const programs = require(path.join(folder, 'program-storage.cjs'));
const packs = require(path.join(folder, 'fnpack-store.cjs'));
const key = 'offlinecad-autosave-v7';
const project = (name) => ({ format: 'OfflineCAD', version: 44, nodes: [], name });
const filename = (type) => (type === 'fnpack' ? 'Paket-Autosicherung.fnpack' : 'autosicherung-cad-v7.json');
async function session(directory, type) {
  if (type === 'fnpack') {
    const store = packs.createFnpackStore({ recoveryFile: path.join(directory, filename(type)) });
    const old = await store.openRecovery();
    return {
      name: old.project?.name,
      write: async (name) => {
        const result = await store.saveRecovery({ project: project(name), blocks: [] });
        assert.equal(result.saved, true);
      },
      close: () => store.close(),
    };
  }
  const store = programs.createProgramStore(directory);
  store.initialize();
  const { revision, value } = store.read(key);
  return {
    name: value ? JSON.parse(value).name : undefined,
    write: (name) =>
      store.changeRecovery({
        key,
        revision,
        value: JSON.stringify(project(name)),
      }),
    close: async () => {},
  };
}
async function writer() {
  const { type, directory } = JSON.parse(process.env.FORMNARO_FAULT_TEST);
  const s = await session(directory, type);
  assert.equal(s.name, 'Original');
  try {
    await s.write('A');
    process.send({ ok: true });
  } catch (e) {
    process.send({ ok: false, code: e.code, message: e.message });
  } finally {
    await s.close();
  }
}
async function runCase(type, fault) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'Formnaro QA ä-'));
  const directory = path.join(root, 'Daten'),
    target = path.join(directory, filename(type));
  const owned = [];
  function track(child) {
    const status = { child, exit: null };
    status.finished = new Promise((resolve) => {
      child.on('error', (e) => {
        status.error = e;
      });
      child.once('close', (code, signal) => {
        status.exit = { code, signal };
        resolve(status.exit);
      });
    });
    owned.push(status);
    return status;
  }
  async function wait(fn) {
    const deadline = Date.now() + 30000;
    while (!fn()) {
      for (const entry of owned) if (entry.error) throw entry.error;
      if (Date.now() > deadline) throw Error('Timeout: ' + type + ' ' + fault);
      await delay(25);
    }
  }
  const read = async (expected) => {
    const s = await session(directory, type);
    try {
      assert.equal(s.name, expected);
    } finally {
      await s.close();
    }
  };
  try {
    const original = await session(directory, type);
    await original.write('Original');
    await original.close();
    const before = fs.readFileSync(target);
    let locker;
    if (fault === 'locked') {
      locker = track(
        spawn(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            "$ErrorActionPreference='Stop'; $h=[IO.File]::Open($env:QA_TARGET,'Open','Read','Read'); try{ [Console]::WriteLine('ready'); [Console]::ReadLine() | Out-Null }finally{$h.Dispose()}",
          ],
          { windowsHide: true, env: { ...process.env, QA_TARGET: target }, stdio: ['pipe', 'pipe', 'inherit'] },
        ),
      );
      let ready = false;
      locker.child.stdout.on('data', (d) => {
        if (d.toString().includes('ready')) ready = true;
      });
      await wait(() => ready || locker.exit);
      assert(ready, 'Windows did not lock target');
    }
    const config = { type, directory, target, folder, fault: ['crash', 'race'].includes(fault) ? 'pause' : fault };
    const proc = track(
      fork(script, ['--writer'], {
        execArgv: ['--require', hook],
        windowsHide: true,
        env: { ...process.env, FORMNARO_FAULT_TEST: JSON.stringify(config) },
      }),
    );
    let outcome;
    proc.child.on('message', (m) => {
      outcome = m;
    });
    if (config.fault === 'pause') {
      const marker = path.join(directory, 'paused');
      await wait(() => fs.existsSync(marker) || proc.exit);
      assert(fs.existsSync(marker), 'Writer did not reach atomic replace');
      assert.deepEqual(fs.readFileSync(target), before);
      if (fault === 'crash') {
        assert(proc.child.kill());
        await proc.finished;
        assert.notEqual(proc.exit.code, 0);
        assert.equal(outcome, undefined);
      } else {
        const second = await session(directory, type);
        assert.equal(second.name, 'Original');
        let error;
        try {
          await second.write('B');
        } catch (e) {
          error = e;
        } finally {
          await second.close();
          fs.writeFileSync(path.join(directory, 'resume'), 'go');
        }
        await wait(() => proc.exit);
        assert.equal(proc.exit.code, 0);
        assert.equal(
          Number(outcome.ok) + Number(!error),
          1,
          'Two saves based on the same revision must have exactly one winner',
        );
        assert.match((error ?? outcome).message, /geändert|bereits|inzwischen|belegt/);
        await read(error ? 'A' : 'B');
        assert.deepEqual(fs.readFileSync(target + '.vorher'), before);
        return;
      }
    } else {
      await wait(() => proc.exit);
      assert.equal(proc.exit.code, 0);
      assert.equal(outcome.ok, false);
      if (fault === 'full') assert.equal(fs.readFileSync(path.join(directory, 'partial'), 'utf8'), '7');
      assert.match(outcome.message, /ENOSPC|EPERM|EBUSY|EACCES|nicht .*gespeichert/);
      if (locker) {
        locker.child.stdin.end('\n');
        await locker.finished;
        assert.equal(locker.exit.code, 0);
      }
      assert(!fs.readdirSync(directory).some((n) => n.endsWith('.tmp')));
    }
    assert.deepEqual(fs.readFileSync(target), before);
    await read('Original');
    const retry = await session(directory, type);
    await retry.write('Neu');
    await retry.close();
    await read('Neu');
    assert.deepEqual(fs.readFileSync(target + '.vorher'), before);
  } finally {
    for (const entry of owned) if (!entry.exit) entry.child.kill();
    await Promise.all(owned.map((e) => e.finished));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
if (process.argv[2] === '--writer') await writer();
else {
  assert.equal(process.platform, 'win32');
  const results = [];
  for (const type of ['ocad', 'fnpack'])
    for (const fault of ['full', 'locked', 'crash', 'race']) {
      try {
        await runCase(type, fault);
        results.push({ type, fault, ok: true });
        console.log('PASS', type, fault);
      } catch (e) {
        console.error('FAIL', type, fault, e);
        results.push({ type, fault, ok: false, error: e.message });
      }
    }
  if (!archive) {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'formnaro-utility-'));
    try {
      const env = { ...process.env, FORMNARO_STORAGE_FIXTURE: fixture };
      delete env.ELECTRON_RUN_AS_NODE;
      const res = spawnSync(
        require('electron'),
        [fileURLToPath(new URL('./verify-storage-electron.cjs', import.meta.url))],
        { windowsHide: true, env, encoding: 'utf8', timeout: 90000 },
      );
      if (res.error) throw res.error;
      assert.equal(res.status, 0, res.stderr);
      assert.equal(fs.readFileSync(path.join(fixture, 'verified'), 'utf8'), '6');
      console.log('PASS Electron utilityProcess: 6 competing writer pairs');
    } finally {
      fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
  if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(results, null, 2));
  assert(results.length === 8 && results.every((r) => r.ok));
}

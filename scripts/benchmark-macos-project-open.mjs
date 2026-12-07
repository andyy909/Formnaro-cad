import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';

const [baseline, candidate, evidence] = process.argv.slice(2).map(p => path.resolve(p));
assert.ok(baseline && candidate && evidence);
assert.equal(process.platform + '/' + process.arch, 'darwin/arm64');
const filename = 'schraeggetriebe-6zu1.ocad';
const fixtureSha = '0f837d9125550c147ebf90109427cddab03e5bf60e95510ee4bff85c9850de00';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const report = { ok: false, os: execFileSync('sw_vers', { encoding: 'utf8' }).trim(),
  arch: process.arch, fixtureSha, method: 'Fresh processes and profiles; preloaded File to settled CAD; no disk or picker time', runs: [] };
await mkdir(evidence, { recursive: true });
const save = () => writeFile(path.join(evidence, 'result.json'), JSON.stringify(report, null, 2));
async function wait(probe, limit, label) {
  const end = Date.now() + limit;
  do {
    const value = await probe();
    if (value) return value;
    await delay(250);
  } while (Date.now() < end);
  throw Error('Timed out: ' + label);
}
async function connect(url) {
  assert.match(url, /^ws:\/\/127\.0\.0\.1:\d+\//);
  const ws = new WebSocket(url);
  const pending = new Map();
  let next = 0;
  ws.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data);
    pending.get(msg.id)?.(msg);
  });
  await wait(() => ws.readyState === WebSocket.OPEN, 10000, 'CDP socket');
  const call = (method, params = {}, timeout = 30000) => new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error('Timed out: ' + method));
    }, timeout);
    pending.set(id, msg => {
      clearTimeout(timer);
      pending.delete(id);
      if (msg.error) reject(Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression, timeout) => {
    const reply = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeout);
    if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result.value;
  };
  return { call, evaluate, close: () => ws.close() };
}
async function measure(bundle, revision, index) {
  const log = path.join(evidence, index + '-' + revision + '.log');
  const home = path.join(path.dirname(evidence), 'profile-' + index + '-' + revision);
  const executable = path.join(bundle, 'Formnaro.app/Contents/MacOS/Formnaro');
  const bytes = await readFile(path.join(bundle, 'Formnaro.app/Contents/Resources/examples', filename));
  assert.equal(hash(bytes), fixtureSha);
  const logHandle = await open(log, 'w');
  const child = spawn(executable, ['--formnaro-diagnostics', '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0', '--inspect=127.0.0.1:0'], {
    cwd: bundle, env: { ...process.env, FORMNARO_DIAGNOSTIC_HOME: home },
    detached: true, stdio: ['ignore', logHandle.fd, logHandle.fd] });
  let spawnError, page, main;
  child.once('error', error => { spawnError = error; });
  try {
    await logHandle.close();
    const extract = async pattern => {
      if (spawnError) throw spawnError;
      assert.equal(child.exitCode, null, 'App exited during startup');
      return (await readFile(log, 'utf8')).match(pattern)?.[1];
    };
    const inspector = await wait(() => extract(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/), 30000, 'main inspector');
    main = await connect(inspector);
    const identity = await main.evaluate(
      "(() => { const app = process.getBuiltinModule('module').createRequire(process.execPath)('electron').app; return [app.getPath('userData'), app.getPath('sessionData'), process.arch, process.execPath]; })()");
    assert.deepEqual(identity, [path.join(home, 'profile'), path.join(home, 'profile'), 'arm64', executable]);
    const port = await wait(() => extract(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//), 45000, 'renderer port');
    const target = await wait(async () => {
      try {
        const res = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(2000) });
        return (await res.json()).find(t => t.type === 'page' && t.url.startsWith('file:') && new URL(t.url).pathname.endsWith('/dist/index.html'));
      } catch { return undefined; }
    }, 90000, 'CAD window');
    page = await connect(target.webSocketDebuggerUrl);
    const testUrl = new URL(target.url);
    testUrl.searchParams.set('test', '1');
    await page.call('Page.navigate', { url: testUrl.href });
    await wait(async () => {
      try { return await page.evaluate('window.__cadReady === true && !!window.__cadTest', 4000); }
      catch { return false; }
    }, 120000, 'CAD readiness');
    const gpu = await page.evaluate("(() => { const gl = document.querySelector('#viewport canvas')?.getContext('webgl2') ?? document.querySelector('canvas')?.getContext('webgl2'); const info = gl?.getExtension('WEBGL_debug_renderer_info'); return { webgl2: !!gl, renderer: info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL) }; })()");
    assert.ok(gpu.webgl2, 'No WebGL2 canvas');
    const shot = async () => (await page.call('Page.captureScreenshot', { format: 'png' })).data;
    const empty = await shot();
    const measurement = await page.evaluate('(async () => {' +
      'const app = window.__cadTest; await app.settled();' +
      'const bytes = Uint8Array.from(atob(' + JSON.stringify(bytes.toString('base64')) + '), c => c.charCodeAt(0));' +
      'const file = new File([bytes], ' + JSON.stringify(filename) + ');' +
      'const started = performance.now(); await app.openFile(file); await app.settled();' +
      'const elapsedMs = performance.now() - started; const model = app.getModel();' +
      'return { elapsedMs, parts: model.nodes.length, joints: model.joints.joints.length, couplings: model.joints.gears.length, quality: app.getQuality?.() }; })()', 180000);
    assert.deepEqual([measurement.parts, measurement.joints, measurement.couplings], [10, 3, 2]);
    assert.ok(measurement.elapsedMs > 0);
    const loaded = await shot();
    assert.notEqual(loaded, empty, 'Viewport screenshot unchanged after load');
    await writeFile(path.join(evidence, index + '-' + revision + '.png'), Buffer.from(loaded, 'base64'));
    const sample = { revision, gpu, ...measurement };
    console.log('Measured', JSON.stringify(sample));
    return sample;
  } finally {
    page?.close();
    const exited = () => child.exitCode !== null || child.signalCode !== null;
    if (child.pid && !exited()) {
      // Only the isolated runner app is under test. Stop it through Electron
      // before signalling helpers, or Chromium may restart them during teardown.
      try {
        await main?.evaluate("setTimeout(() => process.getBuiltinModule('module').createRequire(process.execPath)('electron').app.exit(0), 50); true", 3000);
        await wait(exited, 8000, 'Electron app exit');
      } catch {
        if (!exited()) {
          console.warn('Force-stopping isolated benchmark process group', child.pid);
          try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
          await wait(exited, 8000, 'isolated app termination');
        }
      } finally { main?.close(); }
    } else { main?.close(); }
    await delay(1500);
  }
}
try {
  const order = ['r3', 'r91', 'r91', 'r3', 'r3', 'r91'];
  for (const [i, revision] of order.entries()) {
    console.log('Starting run', i + 1, revision);
    const run = await measure(revision === 'r3' ? baseline : candidate, revision, i + 1);
    console.log(JSON.stringify(run));
    report.runs.push(run);
    await save();
  }
  for (const row of report.runs) {
    assert.ok(row.quality, 'Missing display quality');
    assert.deepEqual(row.quality, report.runs[0].quality, 'Display quality differs');
    assert.deepEqual(row.gpu, report.runs[0].gpu, 'Graphics backend differs');
  }
  report.summary = Object.fromEntries(['r3', 'r91'].map(revision => {
    const ms = report.runs.filter(r => r.revision === revision).map(r => r.elapsedMs).sort((a, b) => a - b);
    return [revision, { minMs: ms[0], medianMs: ms[1], maxMs: ms[2] }];
  }));
  report.ok = true;
} catch (error) {
  report.error = error.stack;
  throw error;
} finally { await save(); }

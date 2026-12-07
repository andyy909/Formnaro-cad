import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';

const [bundle, fixture, evidence] = process.argv.slice(2, 5).map(p => path.resolve(p));
const revision = process.argv[5];
assert.ok(bundle && fixture && evidence && revision);
assert.equal(process.platform, 'darwin');
assert.equal(process.arch, revision === 'r91' ? 'arm64' : 'x64');
const filename = 'schraeggetriebe-6zu1.ocad';
const fixtureSha = '0f837d9125550c147ebf90109427cddab03e5bf60e95510ee4bff85c9850de00';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const report = { ok: false, os: execFileSync('sw_vers', { encoding: 'utf8' }).trim(),
  arch: process.arch, fixtureSha, method: 'Isolated app and external TEST file from the verified ZIP' };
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
  const bytes = await readFile(fixture);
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
    assert.deepEqual(identity, [path.join(home, 'profile'), path.join(home, 'profile'), process.arch, executable]);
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
    report.window = true;
    report.gpuProbe = await page.evaluate("(() => ({ webgl2: !!document.createElement('canvas').getContext('webgl2'), ready: window.__cadReady === true }))()");
    console.log('Initial window', JSON.stringify(report.gpuProbe));
    await save();
    await wait(async () => {
      try { return await page.evaluate('window.__cadReady === true && !!window.__cadTest', 4000); }
      catch { return false; }
    }, process.arch === 'x64' ? 45000 : 120000, 'CAD readiness').catch(async error => {
      if (process.arch !== 'x64') throw error;
      const shot = await page.call('Page.captureScreenshot', { format: 'png' }).catch(() => null);
      if (shot) await writeFile(path.join(evidence, 'intel-window.png'), Buffer.from(shot.data, 'base64'));
      report.gpuProbe = await page.evaluate("(() => ({ webgl2: !!document.createElement('canvas').getContext('webgl2'), ready: window.__cadReady === true }))()");
      if (report.gpuProbe.webgl2) throw error;
      return false;
    });
    if (process.arch === 'x64' && report.gpuProbe.webgl2 === false &&
        !(await page.evaluate('window.__cadReady === true'))) {
      return { revision, status: 'blocked-no-webgl2', details: 'Native app window inspected; 3D load not verified' };
    }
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
  report.load = await measure(bundle, revision, 1);
  report.ok = report.load.status !== 'blocked-no-webgl2';
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report.error = error.stack;
  throw error;
} finally { await save(); }

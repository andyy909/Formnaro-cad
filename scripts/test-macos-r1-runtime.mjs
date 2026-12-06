import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open, mkdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { run as runFreeCAD } from '../backend/freecad-macos.cjs';

const [bundleDir, resultDir] = process.argv.slice(2).map(p => path.resolve(p));
assert(bundleDir && resultDir, 'Pass the extracted package directory and evidence directory.');
assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
await mkdir(resultDir, { recursive: true });

const resources = path.join(bundleDir, 'Formnaro.app/Contents/Resources');
const executable = path.join(bundleDir, 'Formnaro.app/Contents/MacOS/Formnaro');
const filename = 'schraeggetriebe-6zu1.ocad';
const stepFile = 'Antriebswelle.step';
const log = path.join(resultDir, 'Formnaro-start.log');
const report = { ok: false, platform: process.platform, architecture: process.arch, checks: {} };
const checks = report.checks;
const saveReport = () => writeFile(path.join(resultDir, 'result.json'), JSON.stringify(report, null, 2));
async function waitFor(probe, timeout, description) {
  const end = Date.now() + timeout;
  do {
    const value = await probe();
    if (value) return value;
    await delay(250);
  } while (Date.now() < end);
  throw Error('Timed out waiting for ' + description);
}

let processHandle, socket, spawnError;
const pending = new Map(), exceptions = [];
let id = 0;
function send(method, params = {}, timeout = 30000) {
  const request = ++id;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(request);
      reject(Error('Timed out: ' + method));
    }, timeout);
    pending.set(request, data => {
      clearTimeout(timer);
      if (data.error) reject(Error(JSON.stringify(data.error)));
      else resolve(data.result);
    });
    socket.send(JSON.stringify({ id: request, method, params }));
  });
}
async function evaluate(expression, timeout) {
  const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeout);
  if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
  return reply.result.value;
}
async function screenshot(filename) {
  const snapshot = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(resultDir, filename), Buffer.from(snapshot.data, 'base64'));
}

try {
  const build = JSON.parse(await readFile(path.join(bundleDir, 'BUILD-MACOS.json'), 'utf8'));
  assert.equal(build.revision, 'r1');
  assert.equal(build.arch, 'arm64');
  checks.package = { version: build.version, revision: build.revision, architecture: build.arch };

  const handle = await open(log, 'w');
  try {
    processHandle = spawn(executable, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'], {
      cwd: bundleDir, stdio: ['ignore', handle.fd, handle.fd], detached: true,
    });
    processHandle.once('error', error => { spawnError = error; });
  } finally { await handle.close(); }

  const target = await waitFor(async () => {
    if (spawnError) throw spawnError;
    if (processHandle.exitCode !== null || processHandle.signalCode !== null)
      throw Error('Formnaro exited before creating a window: ' + (processHandle.exitCode ?? processHandle.signalCode));
    const port = (await readFile(log, 'utf8')).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1];
    if (!port) return;
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(2000) });
      return (await response.json()).find(t => t.type === 'page' && t.url.startsWith('file:'));
    } catch { return undefined; }
  }, 90000, 'the packaged Formnaro window');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await waitFor(() => socket.readyState === WebSocket.OPEN, 10000, 'the local test connection');
  socket.addEventListener('message', event => {
    const data = JSON.parse(event.data), receive = pending.get(data.id);
    if (receive) {
      pending.delete(data.id);
      receive(data);
    } else if (data.method === 'Runtime.exceptionThrown') {
      exceptions.push(data.params.exceptionDetails.exception?.description ?? data.params.exceptionDetails.text);
    }
  });
  await send('Runtime.enable');
  await waitFor(() => evaluate('window.__cadReady === true'), 150000, 'the CAD start screen');
  checks.start = await evaluate(`(() => {
    const canvas = document.querySelector('#viewport canvas') ?? document.querySelector('canvas');
    const gl = canvas?.getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return { title: document.title, ready: window.__cadReady, webgl2: !!gl,
      renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null };
  })()`);
  assert.equal(checks.start.ready, true);
  await saveReport();
  await screenshot('01-Start.png').catch(error => { checks.start.screenshotError = error.message; });

  const testPage = new URL(target.url);
  testPage.searchParams.set('test', '1');
  await send('Page.navigate', { url: testPage.href });
  await waitFor(() => evaluate('!!window.__cadTest'), 150000, 'the CAD test interface');
  const bytes = await readFile(path.join(resources, 'examples', filename));
  checks.gearbox = await evaluate(`(async () => {
    const app = window.__cadTest;
    const input = Uint8Array.from(atob(${JSON.stringify(bytes.toString('base64'))}), c => c.charCodeAt(0));
    const started = performance.now();
    await app.openFile(new File([input], ${JSON.stringify(filename)}));
    await app.settled();
    const model = app.getModel();
    return { elapsedMs: performance.now() - started, parts: model.nodes.length,
      joints: model.joints.joints.length, couplings: model.joints.gears.length };
  })()`, 240000);
  assert.deepEqual([checks.gearbox.parts, checks.gearbox.joints, checks.gearbox.couplings], [10, 3, 2]);

  checks.pose = await evaluate(`(async () => {
    const app = window.__cadTest;
    const joint = app.getModel().joints.joints.find(item => item.id === 'gear-joint-0');
    app.select([{rootId: joint.childId, path: []}]);
    app.actions.joints();
    await new Promise(resolve => setTimeout(resolve, 500));
    const input = document.querySelector('#joint-motion input[data-joint-id="gear-joint-0"]');
    input.value = '120';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 400));
    document.getElementById('joint-apply').click();
    for (let attempt = 0; attempt < 600 && app.jointsUI.state(); attempt++)
      await new Promise(resolve => setTimeout(resolve, 100));
    await app.settled();
    return app.getModel().joints.joints.map(item => Math.round(item.value));
  })()`, 100000);
  assert.deepEqual(checks.pose, [120, -60, 20]);
  await saveReport();
  await screenshot('02-Schraeggetriebe.png').catch(error => { checks.gearbox.screenshotError = error.message; });

  const step = await evaluate(`(async () => {
    const app = window.__cadTest;
    const model = app.getModel();
    const shaft = model.nodes.find(node => node.id === model.joints.joints.find(j => j.id === 'gear-joint-0').childId);
    const before = app.serialize(), undo = app.undoDepth(), started = performance.now();
    const result = await app.controller.exportModel({format: 'step', ids: [shaft.id]});
    const elapsedMs = performance.now() - started;
    let binary = '';
    for (let i = 0; i < result.data.length; i += 32768)
      binary += String.fromCharCode(...result.data.subarray(i, i + 32768));
    return { source: {name: shaft.name, id: shaft.id, stats: shaft.stats}, elapsedMs,
      modelUnchanged: before === app.serialize() && undo === app.undoDepth(), data: btoa(binary) };
  })()`, 150000);
  assert.match(step.source.name, /Antriebswelle/);
  assert.equal(step.modelUnchanged, true);
  const output = Buffer.from(step.data, 'base64');
  assert.ok(output.toString('ascii', 0, 20).startsWith('ISO-10303-21;'));
  await writeFile(path.join(resultDir, stepFile), output);
  delete step.data;
  checks.step = { ...step, bytes: output.length, sha256: createHash('sha256').update(output).digest('hex') };
  await saveReport();

  const root = path.join(resources, 'freecad');
  const worker = path.join(resultDir, 'freecad-read-step.py');
  await writeFile(worker, `from pathlib import Path
import json
import math
import FreeCAD
import Part

root = Path(__file__).parent
source = json.loads((root / 'result.json').read_text())['checks']['step']['source']['stats']
shape = Part.read(str(root / '${stepFile}'))
box = shape.BoundBox
bounds = [[box.XMin, box.YMin, box.ZMin], [box.XMax, box.YMax, box.ZMax]]
proof = dict(version='.'.join(FreeCAD.Version()[:3]), valid=shape.isValid(), solids=len(shape.Solids),
             closed=all(s.isClosed() for s in shape.Solids), volumeMm3=shape.Volume,
             sourceVolumeMm3=source['volume'], boundsMm=bounds)
proof['volumeMatches'] = math.isclose(proof['volumeMm3'], proof['sourceVolumeMm3'], rel_tol=1e-7)
proof['boundsMatch'] = all(max(abs(a - b) for a, b in zip(coords, source['bounds'][face])) < 0.1
                           for face, coords in zip(('min', 'max'), bounds))
(root / 'freecad-result.json').write_text(json.dumps(proof, indent=2))
assert proof['valid'] and proof['closed'] and proof['solids'] == source['solids'] == 2, proof
assert proof['volumeMatches'] and proof['boundsMatch'], proof
`);
  await runFreeCAD({ runtime: { root }, exe: path.join(root, 'FreeCAD.app/Contents/Resources/bin/freecadcmd'),
    job: resultDir, worker, timeout: 90000 });
  checks.freecad = JSON.parse(await readFile(path.join(resultDir, 'freecad-result.json'), 'utf8'));
  assert.equal(checks.freecad.valid, true);
  assert.equal(checks.freecad.closed, true);
  assert.equal(checks.freecad.solids, 2);
  assert.equal(checks.freecad.volumeMatches, true);
  assert.equal(checks.freecad.boundsMatch, true);
  report.ok = true;
} catch (error) {
  report.error = error.stack;
  process.exitCode = 1;
} finally {
  socket?.close();
  if (processHandle?.pid && processHandle.exitCode === null && processHandle.signalCode === null) {
    try { process.kill(-processHandle.pid, 'SIGKILL'); } catch {}
  }
  report.rendererExceptions = exceptions;
  await saveReport();
  console.log(JSON.stringify(report, null, 2));
}

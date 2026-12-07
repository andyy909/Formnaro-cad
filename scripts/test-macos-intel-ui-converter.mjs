#!/usr/bin/env node
// Drives one real STL→STEP conversion through the packaged Formnaro window with
// a fresh profile and a minimal PATH that contains no Node, Python or developer
// tool installation. The converter must come from the app bundle itself.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir, open, readFile, rm, writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';
import { gpuArguments } from './macos-gpu-args.mjs';

const [bundleDir, resultDir] = process.argv.slice(2).map(value => path.resolve(value));
assert(bundleDir && resultDir, 'Pass the extracted package directory and evidence directory.');
assert.equal(process.platform, 'darwin');
await mkdir(resultDir, {recursive: true});
const executable = path.join(bundleDir, 'Formnaro.app', 'Contents', 'MacOS', 'Formnaro');
const resources = path.join(bundleDir, 'Formnaro.app', 'Contents', 'Resources');
const example = path.join(resources, 'converter', 'examples', 'platte-mit-bohrungen.stl');
const profile = path.join(process.env.HOME, 'Library', 'Application Support', 'offlinecad');
await rm(profile, {recursive: true, force: true});
await mkdir(profile, {recursive: true});
const logFile = path.join(resultDir, 'Formnaro-ui-converter.log');
setTimeout(() => {
  console.error('Formnaro test watchdog expired');
  process.exit(1);
}, Number(process.env.FORMNARO_TEST_TIMEOUT_MS || 3600000)).unref();
const report = {ok: false, checks: {}, platform: process.platform, arch: process.arch,
  path: '/usr/bin:/bin:/usr/sbin:/sbin'};
const handle = await open(logFile, 'w');
let child;
try {
  child = spawn(executable, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--inspect=127.0.0.1:0', ...gpuArguments()], {
    cwd: bundleDir,
    env: {...process.env, PATH: report.path},
    stdio: ['ignore', handle.fd, handle.fd], detached: true,
  });
} finally {
  await handle.close();
}
const pending = new Map();
let sequence = 0;
const evalTimeout = Number(process.env.FORMNARO_EVAL_TIMEOUT_MS || 30000);
function call(method, params = {}, client, timeout = evalTimeout) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error('Timed out: ' + method));
    }, timeout);
    pending.set(id, data => {
      clearTimeout(timer);
      if (data.error) reject(Error(JSON.stringify(data.error)));
      else resolve(data.result);
    });
    client.send(JSON.stringify({id, method, params}));
  });
}
async function evaluate(expression, client, timeout = evalTimeout) {
  const reply = await call('Runtime.evaluate', {
    expression, awaitPromise: true, returnByValue: true,
  }, client, timeout);
  if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
  return reply.result.value;
}
function connect(url) {
  const client = new WebSocket(url);
  client.addEventListener('message', event => {
    const data = JSON.parse(event.data);
    const receive = pending.get(data.id);
    if (receive) {
      pending.delete(data.id);
      receive(data);
    }
  });
  return client;
}
async function waitFor(probe, timeout, description) {
  const end = Date.now() + timeout;
  do {
    const value = await probe();
    if (value) return value;
    await delay(100);
  } while (Date.now() < end);
  throw Error('Timed out waiting for ' + description);
}
let socket, inspector;
try {
  const page = await waitFor(async () => {
    if (child.exitCode !== null) throw Error('Formnaro exited before creating a window');
    const text = await readFile(logFile, 'utf8');
    const port = text.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1];
    if (!port) return;
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/json/list', {signal: AbortSignal.timeout(2000)});
      return (await response.json()).find(target => target.type === 'page' && target.url.startsWith('file:'));
    } catch { return undefined; }
  }, Number(process.env.FORMNARO_START_TIMEOUT_MS || 120000), 'the packaged Formnaro window');
  socket = connect(page.webSocketDebuggerUrl);
  await waitFor(() => socket.readyState === WebSocket.OPEN, 10000, 'the renderer connection');
  await call('Runtime.enable', {}, socket);
  const inspectorUrl = await waitFor(async () => {
    const text = await readFile(logFile, 'utf8');
    return text.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/)?.[1];
  }, 15000, 'the main-process inspector');
  inspector = connect(inspectorUrl);
  await waitFor(() => inspector.readyState === WebSocket.OPEN, 10000, 'the main-process connection');
  report.checks.main = await evaluate(`(() => {
    const process = globalThis.process;
    return {path: process.env.PATH, resourcesPath: process.resourcesPath,
      converter: process.resourcesPath + '/converter/Formnaro-Konverter'};
  })()`, inspector);
  assert.equal(report.checks.main.path, report.path);
  assert.equal(await evaluate("process.getBuiltinModule('fs').existsSync(process.resourcesPath + '/converter/Formnaro-Konverter')", inspector), true);
  const testPage = new URL(page.url);
  testPage.searchParams.set('test', '1');
  await call('Page.navigate', {url: testPage.href}, socket, 30000);
  await waitFor(() => evaluate('window.__cadReady === true && !!window.__cadTest', socket), 240000, 'the CAD test interface');
  const bytes = (await readFile(example)).toString('base64');
  const opened = await evaluate(`(() => {
    const app = window.__cadTest;
    const input = app.functionsUI.file;
    const click = input.click;
    let route = false;
    input.click = () => { route = true; };
    const button = document.querySelector('.file-actions [data-action="stl-to-step"]');
    if (button) button.click();
    else app.actions['stl-to-step']();
    input.click = click;
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(${JSON.stringify(bytes)}), c => c.charCodeAt(0))],
      'platte-mit-bohrungen.stl'));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', {bubbles: true}));
    return {route, usedButton: !!button};
  })()`, socket, 30000);
  assert.equal(opened.route, true);
  report.checks.route = opened.usedButton ? 'file-actions STL to STEP button' : 'Functions action';
  await waitFor(() => evaluate("window.__cadTest.functionsUI.state()?.regions > 0 && !window.__cadTest.functionsUI.state()?.busy", socket),
    Number(process.env.FORMNARO_ANALYSIS_TIMEOUT_MS || 120000), 'the converter analysis');
  report.checks.analysis = await evaluate('window.__cadTest.functionsUI.state()', socket);
  await evaluate("document.getElementById('converter-run').click()", socket);
  await waitFor(() => evaluate("window.__cadTest.functionsUI.state()?.hasResult && !window.__cadTest.functionsUI.state()?.busy", socket), Number(process.env.FORMNARO_CONVERSION_TIMEOUT_MS || 600000), 'the packaged conversion');
  report.checks.result = await evaluate(`(() => {
    const state = window.__cadTest.functionsUI.state();
    return {hasResult: state.hasResult, regions: state.regions,
      importEnabled: !document.getElementById('converter-import').disabled,
      status: document.getElementById('converter-status')?.textContent,
      summary: document.getElementById('converter-result')?.textContent};
  })()`, socket);
  assert.equal(report.checks.result.hasResult, true);
  assert.equal(report.checks.result.importEnabled, true);
  const shot = await call('Page.captureScreenshot', {format: 'png'}, socket);
  await writeFile(path.join(resultDir, 'ui-converter.png'), Buffer.from(shot.data, 'base64'));
  await evaluate("document.getElementById('converter-import').click()", socket);
  await waitFor(() => evaluate("window.__cadTest.functionsUI.state()?.projectPreview && !window.__cadTest.functionsUI.state()?.busy", socket), 600000, 'the CAD transfer preview');
  await evaluate("document.getElementById('converter-apply').click()", socket);
  await waitFor(() => evaluate("!window.__cadTest.functionsUI.state()?.projectPreview", socket), 600000, 'the CAD transfer');
  await evaluate('window.__cadTest.settled()', socket, 120000);
  report.checks.transfer = await evaluate(`(() => {
    const model = window.__cadTest.getModel();
    const node = model.nodes.at(-1);
    return {parts: model.nodes.length, kind: node?.kind, source: node?.source,
      hasBrep: !!node?.brep?.data, volume: node?.stats?.volume ?? null};
  })()`, socket);
  assert.equal(report.checks.transfer.kind, 'cad');
  assert.equal(report.checks.transfer.source, 'step');
  assert.equal(report.checks.transfer.hasBrep, true);
  report.ok = true;
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report.error = error.stack;
  process.exitCode = 1;
  try {
    report.checks.stateAtError = await evaluate('window.__cadTest.functionsUI.state()', socket, 20000);
    report.checks.statusAtError = await evaluate("document.getElementById('converter-status')?.textContent ?? ''", socket, 20000);
    report.checks.toastAtError = await evaluate("document.querySelector('.toast')?.textContent ?? ''", socket, 20000);
  } catch {}
} finally {
  socket?.close();
  inspector?.close();
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  }
  await writeFile(path.join(resultDir, 'result.json'), JSON.stringify(report, null, 2));
  if (report.error) console.error(report.error);
}

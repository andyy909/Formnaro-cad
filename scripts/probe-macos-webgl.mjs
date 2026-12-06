#!/usr/bin/env node
// One-off diagnostic: try Chromium GL backends on the Intel runner and report
// which one creates a WebGL2 context for the packaged Formnaro renderer.
import {spawn} from 'node:child_process';
import {mkdir, open, readFile, rm, writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';

const [bundleDir, resultDir] = process.argv.slice(2).map(value => path.resolve(value));
if (!bundleDir || !resultDir) {
  console.error('Usage: node scripts/probe-macos-webgl.mjs <package-dir> <result-dir>');
  process.exit(2);
}
await mkdir(resultDir, {recursive: true});
const executable = path.join(bundleDir, 'Formnaro.app', 'Contents', 'MacOS', 'Formnaro');
const profile = path.join(process.env.HOME, 'Library', 'Application Support', 'offlinecad');
const defaultCombinations = [
  {name: 'default', args: []},
  {name: 'angle-gl', args: ['--use-angle=gl']},
  {name: 'angle-gl-no-sandbox', args: ['--use-angle=gl', '--disable-gpu-sandbox']},
  {name: 'angle-gl-use-gl', args: ['--use-gl=angle', '--use-angle=gl']},
  {name: 'swiftshader-webgl', args: ['--use-gl=angle', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader']},
  {name: 'swiftshader-gl', args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader']},
  {name: 'disable-gpu', args: ['--disable-gpu', '--enable-unsafe-swiftshader']},
  {name: 'in-process-gpu', args: ['--in-process-gpu', '--disable-gpu-sandbox']},
];
// A workflow can provide its own probe matrix as JSON, e.g.
// [{"name":"angle-swiftshader","args":["--use-angle=swiftshader"]}]
const combinations = process.env.FORMNARO_WEBGL_COMBINATIONS
  ? JSON.parse(process.env.FORMNARO_WEBGL_COMBINATIONS)
  : defaultCombinations;
if (!Array.isArray(combinations) || combinations.length === 0
  || combinations.some(entry => typeof entry?.name !== 'string' || !Array.isArray(entry.args))) {
  throw Error('FORMNARO_WEBGL_COMBINATIONS must be a non-empty array of {name, args}');
}
// Rosetta needs a much longer cold start for the translated Electron bundle.
const pageTimeout = Number(process.env.FORMNARO_PROBE_PAGE_TIMEOUT_MS || 30000);
const meta = {
  node: process.version,
  pageTimeout,
  arch: process.arch,
  platform: process.platform,
  combinations: combinations.map(entry => entry.name),
  bundleDir,
};
const results = [];
for (const combination of combinations) {
  await rm(profile, {recursive: true, force: true});
  await mkdir(profile, {recursive: true});
  const logFile = path.join(resultDir, 'probe-' + combination.name + '.log');
  const handle = await open(logFile, 'w');
  let child;
  try {
    child = spawn(executable, [
      '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--inspect=127.0.0.1:0',
      ...combination.args,
    ], {cwd: bundleDir, stdio: ['ignore', handle.fd, handle.fd], detached: true});
  } finally {
    await handle.close();
  }
  const result = {name: combination.name, args: combination.args, log: path.basename(logFile)};
  try {
    const page = await waitFor(async () => {
      const text = await readFile(logFile, 'utf8');
      const port = text.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1];
      if (!port) return;
      try {
        const response = await fetch('http://127.0.0.1:' + port + '/json/list', {signal: AbortSignal.timeout(2000)});
        return (await response.json()).find(target => target.type === 'page' && target.url.startsWith('file:'));
      } catch { return undefined; }
    }, pageTimeout, 'page');
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await waitFor(() => socket.readyState === WebSocket.OPEN, 5000, 'socket');
    let id = 0;
    const pending = new Map();
    socket.addEventListener('message', event => {
      const data = JSON.parse(event.data);
      const receive = pending.get(data.id);
      if (receive) { pending.delete(data.id); receive(data); }
    });
    const evaluate = expression => new Promise((resolve, reject) => {
      const request = ++id;
      const timer = setTimeout(() => { pending.delete(request); reject(Error('evaluate timeout')); }, 30000);
      pending.set(request, data => {
        clearTimeout(timer);
        if (data.error) reject(Error(JSON.stringify(data.error)));
        else resolve(data.result);
      });
      socket.send(JSON.stringify({id: request, method: 'Runtime.evaluate', params: {
        expression, awaitPromise: true, returnByValue: true,
      }}));
    });
    await waitFor(async () => (await evaluate('document.readyState')).result?.value === 'complete', 30000, 'document');
    const state = await evaluate(`(() => {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2');
      const info = gl?.getExtension('WEBGL_debug_renderer_info');
      return {webgl2: !!gl,
        renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null,
        vendor: info ? gl.getParameter(info.UNMASKED_VENDOR_WEBGL) : null,
        cadReady: window.__cadReady === true, cadError: window.__cadError ?? null,
        title: document.title};
    })()`);
    result.state = state.result?.value;
    await waitFor(async () => {
      const value = (await evaluate('window.__cadReady === true || !!window.__cadError')).result?.value;
      return value === true;
    }, 45000, 'CAD start result').catch(() => {});
    result.final = (await evaluate(`({cadReady: window.__cadReady === true, cadError: window.__cadError ?? null})`)).result?.value;
    socket.close();
  } catch (error) {
    result.error = error.message;
  } finally {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    }
    await delay(500);
  }
  results.push(result);
  await writeFile(path.join(resultDir, 'webgl-probe.json'), JSON.stringify({meta, results}, null, 2));
  console.log(JSON.stringify(result));
}
function waitFor(probe, timeout, description) {
  return (async () => {
    const end = Date.now() + timeout;
    do {
      const value = await probe();
      if (value) return value;
      await delay(200);
    } while (Date.now() < end);
    throw Error('Timed out waiting for ' + description);
  })();
}

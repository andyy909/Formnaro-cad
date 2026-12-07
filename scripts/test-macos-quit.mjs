#!/usr/bin/env node
// Dedicated regular-quit check for the packaged macOS app. The Apple Silicon
// r3 run reached its old 20 s shutdown guard, so this check waits up to 120 s
// and records the actual exit code instead of treating a slow quit as success.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir, open, readFile, writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';
import { gpuArguments } from './macos-gpu-args.mjs';

const [bundleDir, resultDir] = process.argv.slice(2).map(value => path.resolve(value));
assert(bundleDir && resultDir, 'Pass the extracted package directory and evidence directory.');
assert.equal(process.platform, 'darwin');
await mkdir(resultDir, {recursive: true});
const executable = path.join(bundleDir, 'Formnaro.app', 'Contents', 'MacOS', 'Formnaro');
const logFile = path.join(resultDir, 'Formnaro-quit.log');
const report = {ok: false, checks: {}, platform: process.platform, arch: process.arch};
const handle = await open(logFile, 'w');
let child;
try {
  child = spawn(executable, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--inspect=127.0.0.1:0', ...gpuArguments()], {
    cwd: bundleDir, stdio: ['ignore', handle.fd, handle.fd], detached: true,
  });
} finally {
  await handle.close();
}
let socket, inspector;
const pending = new Map();
let sequence = 0;
function call(method, params = {}, client, timeout = 30000) {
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
  // The hosted Intel runner has no WebGL2 context. Regular quit must still be
  // checked independently of the CAD viewport becoming ready.
  await delay(3000);
  const startState = await call('Runtime.evaluate', {
    expression: `(() => {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2');
      return {title: document.title, cadReady: window.__cadReady === true,
        cadError: window.__cadError ?? null, webgl2: !!gl};
    })()`, returnByValue: true,
  }, socket);
  report.checks.start = startState.result.value;
  report.checks.ready = true;
  report.checks.startedAt = new Date().toISOString();
  const started = Date.now();
  await call('Runtime.evaluate', {
    expression: "process.mainModule.require('electron').app.quit(); true",
    awaitPromise: false, returnByValue: true,
  }, inspector, 10000).catch(() => {});
  const exit = await Promise.race([
    new Promise(resolve => child.once('exit', (code, signal) => resolve({code, signal}))),
    delay(120000).then(() => null),
  ]);
  report.checks.elapsedMs = Date.now() - started;
  report.checks.exit = exit;
  if (!exit) {
    report.checks.timeoutSeconds = 120;
    throw Error('Regular quit did not finish within 120 s');
  }
  assert.equal(exit.code, 0, 'Regular quit exited with code ' + exit.code + ' signal ' + exit.signal);
  report.ok = true;
  report.checks.regularQuit = true;
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report.error = error.stack;
  process.exitCode = 1;
} finally {
  socket?.close();
  inspector?.close();
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  }
  await writeFile(path.join(resultDir, 'result.json'), JSON.stringify(report, null, 2));
  if (report.error) console.error(report.error);
}

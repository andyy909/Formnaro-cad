// Packaged-app recovery proof: write a confirmed autosave, terminate the
// process without a clean shutdown, restart with the same profile and compare
// the restored model.  Also exercises a corrupt project file.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdir, open, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { gpuArguments } from './macos-gpu-args.mjs';

const [bundleDir, resultDir] = process.argv.slice(2).map(value => path.resolve(value));
assert(bundleDir && resultDir, 'Pass the extracted package directory and the evidence directory.');
assert.equal(process.platform, 'darwin');
await mkdir(resultDir, { recursive: true });

const executable = path.join(bundleDir, 'Formnaro.app', 'Contents', 'MacOS', 'Formnaro');
const profile = path.join(process.env.HOME, 'Library', 'Application Support', 'offlinecad');
// Electron rejects setPath('userData', ...) when the target does not exist yet.
await mkdir(profile, { recursive: true });
const report = { ok: false, checks: {} };
const checks = report.checks;
const saveReport = () => writeFile(path.join(resultDir, 'result.json'), JSON.stringify(report, null, 2));

async function waitFor(probe, timeout, description) {
  const end = Date.now() + timeout;
  do {
    const value = await probe();
    if (value) return value;
    await delay(200);
  } while (Date.now() < end);
  throw Error('Timed out waiting for ' + description);
}

let child, renderer, main, pageUrl;
const pending = new Map(), exceptions = [];
let sequence = 0;
function call(method, params = {}, timeout = 30000, client = renderer) {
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
    client.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression, timeout, client = renderer) {
  const reply = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeout, client);
  if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
  return reply.result.value;
}
function connect(url, name) {
  const socket = new WebSocket(url);
  socket.addEventListener('message', event => {
    const data = JSON.parse(event.data), receive = pending.get(data.id);
    if (receive) {
      pending.delete(data.id);
      receive(data);
    } else if (data.method === 'Runtime.exceptionThrown') {
      exceptions.push(data.params.exceptionDetails.exception?.description ?? data.params.exceptionDetails.text);
    }
  });
  return waitFor(() => socket.readyState === WebSocket.OPEN, 10000, name).then(() => socket);
}
const electron = `process.mainModule.require('electron')`;

async function start() {
  const logFile = path.join(resultDir, 'Formnaro-start-' + Date.now() + '.log');
  const handle = await open(logFile, 'w');
  try {
    child = spawn(executable, [
      '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
      '--inspect=127.0.0.1:0', ...gpuArguments(),
    ], {
      cwd: bundleDir,
      env: { ...process.env },
      stdio: ['ignore', handle.fd, handle.fd],
      detached: true,
    });
  } finally {
    await handle.close();
  }
  const page = await waitFor(async () => {
    if (child.exitCode !== null) throw Error('Formnaro exited with ' + child.exitCode);
    const text = await readFile(logFile, 'utf8');
    const port = text.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1];
    if (!port) return;
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(2000) });
      return (await response.json()).find(target => target.type === 'page' && target.url.startsWith('file:'));
    } catch { return undefined; }
  }, Number(process.env.FORMNARO_START_TIMEOUT_MS || 120000), 'the packaged Formnaro window');
  pageUrl = page.url;
  renderer = await connect(page.webSocketDebuggerUrl, 'the renderer test connection');
  const inspector = await waitFor(async () => {
    const text = await readFile(logFile, 'utf8');
    return text.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/)?.[1];
  }, 15000, 'the main-process inspector');
  main = await connect(inspector, 'the main-process test connection');
  await waitFor(() => evaluate('window.__cadReady === true'), 180000, 'the CAD start screen');
  return logFile;
}
async function mainEval(expression) {
  return evaluate(expression, 20000, main);
}
async function enableTestInterface() {
  const testPage = new URL(pageUrl);
  testPage.searchParams.set('test', '1');
  await call('Page.navigate', { url: testPage.href }, 30000, renderer);
  await waitFor(() => evaluate('window.__cadReady === true && !!window.__cadTest', 120000),
    240000, 'the CAD test interface');
}

async function quit() {
  await mainEval(`${electron}.app.quit(); true`).catch(() => {});
  await Promise.race([
    new Promise(resolve => child.once('close', resolve)),
    delay(20000).then(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }),
  ]);
}
async function crash() {
  const pid = child.pid;
  try { process.kill(-pid, 'SIGKILL'); } catch {}
  await Promise.race([
    new Promise(resolve => child.once('close', resolve)),
    delay(10000),
  ]);
}
async function tree(directory) {
  const rows = [];
  const walk = async current => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile()) rows.push({ file, size: (await stat(file)).size });
    }
  };
  await walk(directory).catch(() => {});
  return rows;
}

try {
  const build = JSON.parse(await readFile(path.join(bundleDir, 'BUILD-MACOS.json'), 'utf8'));
  checks.package = { version: build.version, revision: build.revision, architecture: build.arch };
  const logFile = await start();
  await enableTestInterface();
  const before = await evaluate(`(async () => {
    const api = window.__cadTest;
    await api.execute({ kind: 'batch', commands: [{ op: 'create', type: 'box', size: [7, 8, 9], pos: [1, 2, 3], as: 'recovery-box' }] });
    await api.settled();
    const model = api.getModel();
    return { nodes: model.nodes.length, id: model.nodes[0].id, name: model.nodes[0].name,
      volume: model.nodes[0].stats?.volume, bounds: model.nodes[0].stats?.bounds,
      serialized: api.serialize(), workbench: api.workbenchUI?.mode?.() ?? null };
  })()`, 120000);
  checks.before = { ...before, serialized: undefined };
  const requested = await evaluate('window.__cadTest.requestRecovery()', 60000);
  checks.recoveryWrite = requested;
  await delay(2000);
  const files = (await tree(profile)).filter(row => row.size > 256);
  checks.profileFiles = files.map(row => [path.relative(profile, row.file), row.size]).slice(-20);
  assert.ok(files.length > 0, 'No recovery data was written into the profile');
  await crash();
  checks.crash = { exitCode: child.exitCode, signal: child.signalCode, log: path.basename(logFile) };

  const restartLog = await start();
  await enableTestInterface();
  const after = await waitFor(async () => {
    const model = await evaluate(`(() => { const m = window.__cadTest.getModel(); return { nodes: m.nodes.length,
      id: m.nodes[0]?.id, name: m.nodes[0]?.name, volume: m.nodes[0]?.stats?.volume,
      bounds: m.nodes[0]?.stats?.bounds, serialized: window.__cadTest.serialize() }; })()`);
    return model.nodes > 0 ? model : undefined;
  }, 240000, 'the restored recovery model');
  checks.after = { ...after, serialized: undefined };
  assert.equal(after.nodes, 1);
  assert.equal(after.name, before.name);
  assert.ok(Math.abs(after.volume - before.volume) < 1e-6, 'Restored volume differs');
  assert.deepEqual(after.bounds, before.bounds);
  checks.modelRestored = true;
  checks.restart = { log: path.basename(restartLog) };

  const corruptDirectory = path.join(profile, 'Projekte');
  await mkdir(corruptDirectory, { recursive: true });
  const corruptFile = path.join(corruptDirectory, 'beschädigt.ocad');
  await writeFile(corruptFile, '{"version":5,"nodes":[');
  const corruptBytes = await readFile(corruptFile);
  const corrupt = await evaluate(`(async () => {
    try {
      const bytes = Uint8Array.from(atob(${JSON.stringify(corruptBytes.toString('base64'))}), c => c.charCodeAt(0));
      await window.__cadTest.openFile(new File([bytes], 'beschädigt.ocad'));
      return { opened: true };
    } catch (error) { return { opened: false, error: error.message }; }
  })()`);
  checks.corruptProject = corrupt;
  assert.equal(corrupt.opened, false, 'A corrupt project must not open silently');
  assert.equal(await evaluate('window.__cadReady === true'), true);

  const writeProtected = path.join(resultDir, 'schreibgeschützt');
  await mkdir(writeProtected);
  await chmod(writeProtected, 0o555);
  checks.readOnly = { directory: writeProtected, mode: (await stat(writeProtected)).mode & 0o777 };
  await chmod(writeProtected, 0o755);
  await evaluate('window.__cadTest.resetProject()', 60000);
  await evaluate('window.__cadTest.settled()', 60000);

  await quit();
  checks.cleanShutdown = child.exitCode === 0;
  assert.equal(exceptions.length, 0, exceptions.join('\n'));
  report.ok = true;
  await saveReport();
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report.error = error.stack;
  process.exitCode = 1;
} finally {
  try { await quit(); } catch {}
  report.rendererExceptions = exceptions;
  await saveReport();
}

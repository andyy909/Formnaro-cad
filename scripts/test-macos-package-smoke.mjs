// Runs the already built macOS package on a hosted macOS runner and checks the
// per-user runtime: first start, profile location, examples, application menu,
// theme persistence, window state and clean shutdown.  The CAD/STEP proof lives
// in test-macos-r1-runtime.mjs; this script deliberately does not replace it.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, open, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';

const [bundleDir, resultDir] = process.argv.slice(2).map(value => path.resolve(value));
assert(bundleDir && resultDir, 'Pass the extracted package directory and the evidence directory.');
assert.equal(process.platform, 'darwin');
assert.ok(['arm64', 'x64'].includes(process.arch), 'unexpected runner architecture ' + process.arch);
await mkdir(resultDir, { recursive: true });

const appBundle = path.join(bundleDir, 'Formnaro.app');
const executable = path.join(appBundle, 'Contents', 'MacOS', 'Formnaro');
const resources = path.join(appBundle, 'Contents', 'Resources');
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
    // The Intel runners need software rendering; an Apple Silicon run under
    // Rosetta must keep the default Metal backend, so the flags are injectable.
    const gpuArgs = (process.env.FORMNARO_LAUNCH_ARGS
      ?? '--use-angle=swiftshader --enable-unsafe-swiftshader --disable-gpu-sandbox')
      .split(/\s+/).filter(Boolean);
    child = spawn(executable, [
      '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
      '--inspect=127.0.0.1:0', ...gpuArgs,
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
  }, 120000, 'the packaged Formnaro window');
  pageUrl = page.url;
  renderer = await connect(page.webSocketDebuggerUrl, 'the renderer test connection');
  const inspector = await waitFor(async () => {
    const text = await readFile(logFile, 'utf8');
    return text.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/)?.[1];
  }, 15000, 'the main-process inspector');
  main = await connect(inspector, 'the main-process test connection');
  await waitFor(() => evaluate('window.__cadReady === true', 120000), 240000, 'the CAD start screen');
  return logFile;
}

async function mainEval(expression) {
  return evaluate(expression, 20000, main);
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  await mainEval(`${electron}.app.quit(); true`).catch(() => {});
  await Promise.race([
    new Promise(resolve => child.once('close', resolve)),
    delay(20000).then(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }),
  ]);
}

try {
  const build = JSON.parse(await readFile(path.join(bundleDir, 'BUILD-MACOS.json'), 'utf8'));
  // A Rosetta run executes an x64 package with an arm64 Node, so the expected
  // package architecture is declared explicitly there.
  const expectedPackageArch = process.env.FORMNARO_PACKAGE_ARCH || process.arch;
  assert.equal(build.arch, expectedPackageArch, 'package architecture must match the expectation');
  checks.package = { version: build.version, revision: build.revision, architecture: build.arch, signed: build.signed,
    runnerArchitecture: process.arch, translated: process.arch !== build.arch };
  const logFile = await start();
  const startState = await evaluate(`(() => {
    const canvas = document.querySelector('#viewport canvas') ?? document.querySelector('canvas');
    const gl = canvas?.getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return { ready: window.__cadReady, webgl2: !!gl,
      renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null,
      theme: document.documentElement.dataset.theme,
      language: document.documentElement.lang,
      devicePixelRatio: devicePixelRatio,
      title: document.title };
  })()`);
  assert.equal(startState.ready, true);
  assert.equal(startState.webgl2, true);
  checks.start = startState;
  checks.start.log = path.basename(logFile);
  assert.equal(startState.theme, 'dark', 'A fresh macOS profile must start in dark mode');

  checks.main = await mainEval(`(() => {
    const { app, Menu, BrowserWindow, screen } = ${electron};
    const flat = [];
    const walk = items => items.forEach(item => {
      flat.push({ role: item.role ?? null, label: item.label ?? null });
      if (item.submenu) walk(item.submenu.items);
    });
    walk(Menu.getApplicationMenu().items);
    const win = BrowserWindow.getAllWindows()[0];
    return { userData: app.getPath('userData'), appData: app.getPath('appData'),
      resourcesPath: process.resourcesPath, packaged: app.isPackaged,
      menu: flat, window: { visible: win.isVisible(), bounds: win.getBounds(),
        deviceScaleFactor: screen.getPrimaryDisplay().scaleFactor,
        zoomFactor: win.webContents.getZoomFactor() } };
  })()`);
  assert.equal(checks.main.packaged, true);
  assert.equal(path.resolve(checks.main.userData), path.resolve(profile),
    'Packaged macOS data must live in ~/Library/Application Support/offlinecad');
  assert.ok(!path.resolve(checks.main.userData).startsWith(path.resolve(bundleDir)),
    'The profile must not live inside the .app bundle');
  assert.ok(checks.main.menu.some(item => item.role === 'copy'), 'Missing Copy menu role');
  assert.ok(checks.main.menu.some(item => item.role === 'paste'), 'Missing Paste menu role');
  assert.ok(checks.main.menu.some(item => item.role === 'quit'), 'Missing Quit menu role');
  checks.main.closeMenu = checks.main.menu.some(item => item.role === 'close' || /^close$/i.test(item.label ?? ''));
  assert.equal(checks.main.window.visible, true);

  const examples = path.join(profile, 'Projekte', 'Beispiele');
  const exampleFiles = (await readdir(examples)).filter(name => name.endsWith('.ocad'));
  assert.ok(exampleFiles.length >= 3, 'The first start must seed at least three example projects');
  checks.examples = { directory: examples, files: exampleFiles.sort() };
  const marker = path.join(profile, 'acceptance-write-marker.txt');
  await mainEval(`${electron}.app.getPath('userData'); process.getBuiltinModule('fs').writeFileSync(${JSON.stringify(marker)}, 'outside the app bundle'); true`);
  assert.equal(await readFile(marker, 'utf8'), 'outside the app bundle');
  checks.profileWrite = true;

  const testPage = new URL(pageUrl);
  testPage.searchParams.set('test', '1');
  await call('Page.navigate', { url: testPage.href }, 30000, renderer);
  await waitFor(() => evaluate('window.__cadReady === true && !!window.__cadTest', 120000), 240000, 'the CAD test interface');
  const model = await evaluate(`(async () => {
    const api = window.__cadTest;
    await api.execute({ kind: 'batch', commands: [{ op: 'create', type: 'box', size: [20, 30, 40], pos: [0, 0, 20], as: 'box' }] });
    await api.settled();
    const nodes = api.getModel().nodes;
    return { parts: nodes.length, kind: nodes[0]?.kind, hasBrep: !!nodes[0]?.brep?.data,
      volume: nodes[0]?.stats?.volume ?? null };
  })()`, 120000);
  assert.equal(model.parts, 1);
  assert.equal(model.kind, 'cad');
  assert.equal(model.hasBrep, true);
  checks.model = model;
  await evaluate('window.__cadTest.resetProject()', 60000);
  await evaluate('window.__cadTest.settled()', 60000);

  await evaluate(`(() => {
    window.__cadTest.ui.settings.open();
    const select = document.getElementById('settings-theme');
    select.value = 'light';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await waitFor(() => evaluate("document.documentElement.dataset.theme === 'light'"), 15000, 'the light theme');
  await evaluate("document.getElementById('modal')?.close(); true");
  checks.theme = { initial: 'dark', changed: 'light' };

  await stop();
  checks.cleanShutdown = child.exitCode === 0;
  if (!checks.cleanShutdown) checks.shutdownNote = 'quit did not finish within 20s; process was terminated';
  const restartLog = await start();
  checks.restart = { ready: await evaluate('window.__cadReady === true', 120000),
    theme: await evaluate('document.documentElement.dataset.theme'),
    log: path.basename(restartLog) };
  assert.equal(checks.restart.theme, 'light', 'The selected theme did not survive a restart');
  await stop();
  checks.secondShutdown = child.exitCode === 0;

  assert.equal(exceptions.length, 0, 'Unexpected renderer exceptions: ' + exceptions.join('\n'));
  report.ok = true;
  await saveReport();
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report.error = error.stack;
  process.exitCode = 1;
} finally {
  try { await stop(); } catch {}
  report.rendererExceptions = exceptions;
  await saveReport();
}

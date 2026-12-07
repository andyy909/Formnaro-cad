import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { run as runFreeCAD } from '../backend/freecad-macos.cjs';
import { gpuArguments } from './macos-gpu-args.mjs';

const [bundleDir, resultDir, driverPath, xcuiProject, uiDir] = process.argv.slice(2).map(p => path.resolve(p));
assert(bundleDir && resultDir && driverPath && xcuiProject && uiDir, 'Pass the extracted package directory and evidence directory and AppKit driver.');
assert.equal(process.platform, 'darwin');
assert.ok(['arm64', 'x64'].includes(process.arch), 'unexpected runner architecture ' + process.arch);
await mkdir(resultDir, { recursive: true });

const resources = path.join(bundleDir, 'Formnaro.app/Contents/Resources');
const executable = path.join(bundleDir, 'Formnaro.app/Contents/MacOS/Formnaro');
const filename = 'schraeggetriebe-6zu1.ocad';
const stepFile = 'Antriebswelle.step';
const log = path.join(resultDir, 'Formnaro-start.log');
setTimeout(() => {
  console.error('Formnaro test watchdog expired');
  process.exit(1);
}, Number(process.env.FORMNARO_TEST_TIMEOUT_MS || 3600000)).unref();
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

let processHandle, socket, mainSocket, spawnError, xcui;
const pending = new Map(), exceptions = [], consoleMessages = [];
let id = 0;
function send(method, params = {}, timeout = 30000, client = socket) {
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
    client.send(JSON.stringify({ id: request, method, params }));
  });
}
async function evaluate(expression, timeout, client = socket) {
  const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeout, client);
  if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
  return reply.result.value;
}
async function screenshot(filename) {
  const snapshot = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(resultDir, filename), Buffer.from(snapshot.data, 'base64'));
}

try {
  const build = JSON.parse(await readFile(path.join(bundleDir, 'BUILD-MACOS.json'), 'utf8'));
  assert.ok(['r1', 'r2', 'r3'].includes(build.revision), 'unexpected revision ' + build.revision);
  // Rosetta runs an x64 package on arm64 Node; the expectation is explicit.
  assert.equal(build.arch, process.env.FORMNARO_PACKAGE_ARCH || process.arch);
  checks.package = { version: build.version, revision: build.revision, architecture: build.arch };

  const handle = await open(log, 'w');
  try {
    processHandle = spawn(executable, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--inspect=127.0.0.1:0', ...gpuArguments()], {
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
  }, Number(process.env.FORMNARO_START_TIMEOUT_MS || 90000), 'the packaged Formnaro window');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await waitFor(() => socket.readyState === WebSocket.OPEN, 10000, 'the local test connection');
  function onMessage(event) {
    const data = JSON.parse(event.data), receive = pending.get(data.id);
    if (receive) {
      pending.delete(data.id);
      receive(data);
    } else if (data.method === 'Runtime.exceptionThrown') {
      exceptions.push(data.params.exceptionDetails.exception?.description ?? data.params.exceptionDetails.text);
    } else if (data.method === 'Runtime.consoleAPICalled') {
      consoleMessages.push(data.params.args?.map(item => item.value ?? item.description ?? '').join(' '));
    }
  }
  socket.addEventListener('message', onMessage);
  await send('Runtime.enable');
  const inspector = await waitFor(async () =>
    (await readFile(log, 'utf8')).match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/)?.[1],
  10000, 'the loopback main-process inspector');
  mainSocket = new WebSocket(inspector);
  await waitFor(() => mainSocket.readyState === WebSocket.OPEN, 10000, 'the AppKit test connection');
  mainSocket.addEventListener('message', onMessage);
  await evaluate(`globalThis.__formnaroSavePanelTest = process.getBuiltinModule('module')
    .createRequire(process.execPath)(${JSON.stringify(driverPath)}); true`, 10000, mainSocket);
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
  // Wait for the real computation signal instead of a fixed panel delay. The
  // dialog opens only after the export result exists; a slow mesh export must
  // not be mistaken for a hang and discarded by closing the dialog.
  await evaluate(`(() => {
    const controller = window.__cadTest.controller;
    if (!controller.__r1ExportTrace) {
      controller.__r1ExportTrace = true;
      const exportModel = controller.exportModel.bind(controller);
      controller.exportModel = (options = {}) => {
        const started = performance.now();
        window.__r1Export = { format: options.format, state: 'running', started };
        const pending = exportModel(options);
        pending.then(
          result => { window.__r1Export = { format: options.format, state: 'resolved',
            bytes: result?.data?.length ?? null, elapsedMs: performance.now() - started }; },
          error => { window.__r1Export = { format: options.format, state: 'rejected',
            message: error?.message, code: error?.code, elapsedMs: performance.now() - started }; },
        );
        return pending;
      };
      const query = controller.query.bind(controller);
      controller.query = (kind, options) => {
        if (kind !== 'svgProjection') return query(kind, options);
        const started = performance.now();
        window.__r1Export = { format: 'svg', state: 'running', started };
        const pending = query(kind, options);
        pending.then(
          () => { window.__r1Export = { format: 'svg', state: 'resolved',
            elapsedMs: performance.now() - started }; },
          error => { window.__r1Export = { format: 'svg', state: 'rejected',
            message: error?.message, code: error?.code, elapsedMs: performance.now() - started }; },
        );
        return pending;
      };
    }
    return true;
  })()`, 20000);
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

  const shaft = await evaluate(`(() => {
    const app = window.__cadTest;
    const model = app.getModel();
    const node = model.nodes.find(node => node.id === model.joints.joints.find(j => j.id === 'gear-joint-0').childId);
    app.select([{rootId: node.id, path: []}]);
    return { name: node.name, id: node.id, stats: node.stats, projectName: model.name };
  })()`);
  assert.match(shaft.name, /Antriebswelle/);

  await mkdir(uiDir, { recursive: true });
  const uiLogPath = path.join(resultDir, 'XCUITest.log');
  const uiLog = await open(uiLogPath, 'w');
  try {
    xcui = spawn('xcodebuild', ['test', '-project', xcuiProject, '-scheme', 'SavePanelTests',
      '-destination', 'platform=macOS,arch=' + (process.arch === 'x64' ? 'x86_64' : 'arm64'), '-parallel-testing-enabled', 'NO',
      '-derivedDataPath', path.join(path.dirname(xcuiProject), 'build'),
      '-resultBundlePath', path.join(path.dirname(xcuiProject), 'ui-result.xcresult')],
      { stdio: ['ignore', uiLog.fd, uiLog.fd] });
  } finally { await uiLog.close(); }
  let uiSpawnError;
  xcui.once('error', error => { uiSpawnError = error; });
  const uiRunning = () => {
    if (uiSpawnError) throw uiSpawnError;
    if (xcui.exitCode !== null || xcui.signalCode !== null)
      throw Error('XCUITest exited before finishing. See XCUITest.log.');
  };
  const uiEvents = async () => {
    const text = await readFile(uiLogPath, 'utf8').catch(() => '');
    return text.split('\n').flatMap(line => {
      const payload = line.match(/FORMNARO_UI (\{.*\})$/)?.[1];
      if (!payload) return [];
      try { return [JSON.parse(payload)]; } catch { return []; }
    });
  };
  const uiResponse = async matches => {
    uiRunning();
    return (await uiEvents()).find(matches);
  };
  const uiTail = async () => (await readFile(uiLogPath, 'utf8').catch(() => ''))
    .split('\n').slice(-25).join('\n');
  const ready = await waitFor(() => uiResponse(response => response.state === 'ready'),
    110000, 'XCUITest to initialize macOS UI automation').catch(async error => {
      throw Error(error.message + '\nXCUITest log tail:\n' + await uiTail());
    });
  const controlDir = ready.directory;
  assert.ok(controlDir, 'XCUITest did not report a writable control directory');
  let requestNumber = 0;
  const requestClick = async (action, screenshot = false, name, directory) => {
    const number = ++requestNumber;
    const request = path.join(controlDir, 'request-' + number + '.json');
    const temporary = request + '.tmp';
    await writeFile(temporary, JSON.stringify({ action, screenshot, ...(name ? { name } : {}), ...(directory ? { directory } : {}) }));
    await rename(temporary, request);
    if (action === 'quit') return;
    const proof = await waitFor(() => uiResponse(response => response.request === String(number)),
      90000, 'XCUITest to click ' + action).catch(async error => {
        throw Error(error.message + '\nXCUITest log tail:\n' + await uiTail());
      });
    if (proof.error) {
      await writeFile(path.join(resultDir, 'XCUITest-tree.txt'), proof.accessibilityTree);
      throw Error(proof.error);
    }
    return proof;
  };
  const native = async (...args) => JSON.parse(await evaluate(
    `globalThis.__formnaroSavePanelTest(...${JSON.stringify(args)})`, 20000, mainSocket));
  let panelSerial = 0;
  const exportTimings = checks.exports = {};
  const waitForPanel = async () => {
    const panel = await waitFor(async () => {
      const current = await native('inspect');
      return current?.visible && current.serial > panelSerial && current;
    }, 45000, 'a new macOS save panel');
    panelSerial = panel.serial;
    return panel;
  };
  const openExport = async (format = 'step', scope = 'selection') => {
    const stale = await native('inspect');
    if (stale?.visible) await native('cancel');
    await evaluate(`window.__cadTest.select([{rootId:${JSON.stringify(shaft.id)},path:[]}])`);
    await evaluate(`(() => {
      const app = window.__cadTest;
      globalThis.__formnaroExportBefore = { model: app.serialize(), undo: app.undoDepth() };
      app.actions.export();
      const format = document.getElementById('export-format');
      format.value = ${JSON.stringify(format)};
      if (!format.value) throw Error('Export format missing');
      format.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('export-scope').value = ${JSON.stringify(scope)};
    })()`);
    await waitFor(() => evaluate("!document.getElementById('export-confirm').disabled"),
      10000, 'the export confirm button');
    await evaluate('window.__r1Export = null; true');
    const started = Date.now();
    await evaluate("document.getElementById('export-confirm').click()");
    const outcome = await waitFor(async () => {
      const value = await evaluate('window.__r1Export');
      return value && value.state !== 'running' ? value : undefined;
    }, 240000, 'the CAD export computation').catch(async error => {
      const state = await evaluate('window.__r1Export').catch(() => null);
      throw Error(error.message + (state ? ' | ' + JSON.stringify(state) : ''));
    });
    exportTimings[format] = { ...outcome, panelWaitMs: Date.now() - started };
    await saveReport();
    if (outcome.state === 'rejected')
      throw Error('The export computation failed: ' + (outcome.message ?? 'unknown'));
    try {
      return await waitForPanel();
    } catch (error) {
      const status = await evaluate(`({ status: document.getElementById('export-status')?.textContent,
        toast: document.getElementById('toast')?.textContent,
        modal: document.getElementById('modal')?.open })`).catch(() => null);
      throw Error(error.message + (status ? ' | ' + JSON.stringify(status) : ''));
    }
  };
  const finishExport = async () => {
    await waitFor(() => evaluate("!document.getElementById('modal').open"), 45000, 'the export to finish');
    await evaluate('window.__cadTest.settled()', 90000);
    const unchanged = await evaluate(`(() => {
      const app = window.__cadTest, before = globalThis.__formnaroExportBefore;
      return before.model === app.serialize() && before.undo === app.undoDepth();
    })()`);
    assert.equal(unchanged, true, 'Saving altered the model or undo history');
  };
  const selectDestination = async (directory, name) => {
    await native('set', directory, name);
    return waitFor(async () => {
      const panel = await native('inspect');
      return panel?.name.normalize('NFC') === name.normalize('NFC') && panel.directory.normalize('NFC') === directory.normalize('NFC') && panel;
    }, 5000, 'the native filename and destination');
  };
  const savedBytes = async filename => {
    const file = path.join(resultDir, filename);
    await waitFor(() => stat(file).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    }), 20000, 'the file saved by Formnaro');
    return readFile(file);
  };
  const dirEntries = async directory => (await readdir(directory, { recursive: true }))
    .filter(name => name !== 'result.json');
  const checkCase = async (label, run) => {
    const evidence = dialog[label] = {};
    try {
      await run(evidence);
      evidence.passed = true;
    } catch (error) {
      evidence.error = error.message;
      await native('cancel');
      await evaluate("document.getElementById('modal')?.close()");
    }
    await saveReport();
  };
  const sha256 = value => createHash('sha256').update(value).digest('hex');
  // Content checks beyond a magic number: the saved file must still describe
  // usable geometry and links after the native Save click.
  const zipEntries = file => execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' })
    .trim().split('\n').filter(Boolean);
  const unzipText = (file, entry) => execFileSync('unzip', ['-p', file, entry], {
    encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
  });
  const inspectObj = file => {
    const entries = zipEntries(file);
    assert.ok(entries.includes('model.obj') && entries.includes('model.mtl'), 'OBJ archive entries missing');
    const obj = unzipText(file, 'model.obj'), mtl = unzipText(file, 'model.mtl');
    const vertices = (obj.match(/^v /gm) ?? []).length,
      faces = (obj.match(/^f /gm) ?? []).length,
      maxIndex = Math.max(0, ...(obj.match(/^f (\d+) (\d+) (\d+)$/gm) ?? [])
        .flatMap(line => line.split(' ').slice(1).map(Number)));
    return { entries, vertices, faces, maxIndex, verticesInRange: maxIndex <= vertices,
      mtllib: /^mtllib model\.mtl$/m.test(obj), materials: (mtl.match(/^newmtl /gm) ?? []).length,
      usesMaterials: (obj.match(/^usemtl /gm) ?? []).length,
      nonEmpty: vertices > 0 && faces > 0 && maxIndex <= vertices };
  };
  const inspectGltf = (bytes, label) => {
    const doc = JSON.parse(bytes.toString('utf8'));
    assert.equal(doc.asset?.version, '2.0', label + ' asset version');
    assert.ok(Array.isArray(doc.meshes) && doc.meshes.length > 0, label + ' has no meshes');
    assert.ok(Array.isArray(doc.accessors) && doc.accessors.length >= 2, label + ' has no accessors');
    assert.ok(Array.isArray(doc.bufferViews) && doc.bufferViews.length >= 2, label + ' has no bufferViews');
    const primitives = doc.meshes.flatMap(mesh => mesh.primitives ?? []);
    const meshes = doc.meshes.map(mesh => ({ name: mesh.name ?? null, primitives: mesh.primitives?.length ?? 0 }));
    return { version: doc.asset.version, meshes, primitives: primitives.length,
      indexed: primitives.every(primitive => primitive.indices !== undefined),
      positions: primitives.every(primitive => primitive.attributes?.POSITION !== undefined),
      nodes: doc.nodes?.length ?? 0, buffers: doc.buffers?.length ?? 0 };
  };
  const inspectGlb = bytes => {
    assert.equal(bytes.toString('ascii', 0, 4), 'glTF', 'GLB magic');
    assert.equal(bytes.readUInt32LE(4), 2, 'GLB version');
    assert.equal(bytes.readUInt32LE(8), bytes.length, 'GLB declared length');
    const jsonLength = bytes.readUInt32LE(12);
    assert.equal(bytes.readUInt32LE(16), 0x4e4f534a, 'GLB first chunk is not JSON');
    const json = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength).replace(/\u0000+$/, ''));
    const binOffset = 20 + jsonLength;
    const binLength = bytes.readUInt32LE(binOffset);
    assert.equal(bytes.readUInt32LE(binOffset + 4), 0x004e4942, 'GLB second chunk is not BIN');
    assert.ok(binLength <= bytes.length - binOffset - 8, 'GLB BIN chunk is truncated');
    const parsed = inspectGltf(Buffer.from(JSON.stringify(json)), 'GLB JSON');
    return { ...parsed, jsonChunkBytes: jsonLength, binChunkBytes: binLength };
  };
  const inspect3mf = file => {
    const entries = zipEntries(file);
    assert.ok(entries.includes('3D/3dmodel.model'), '3MF model part missing');
    assert.ok(entries.includes('[Content_Types].xml'), '3MF content types missing');
    assert.ok(entries.includes('_rels/.rels'), '3MF relationships missing');
    const model = unzipText(file, '3D/3dmodel.model');
    const vertices = (model.match(/<vertex\b/g) ?? []).length,
      triangles = (model.match(/<triangle\b/g) ?? []).length,
      objects = (model.match(/<object\b/g) ?? []).length;
    return { entries, vertices, triangles, objects, hasMesh: /<mesh>/.test(model),
      nonEmpty: vertices > 0 && triangles > 0 };
  };
  const inspectSvg = bytes => {
    const text = bytes.toString('utf8');
    assert.match(text, /<svg[ >]/, 'SVG root missing');
    const paths = text.match(/<path\b[^>]*\bd="([^"]*)"/g) ?? [];
    const polylines = text.match(/<(?:polygon|polyline)\b[^>]*\bpoints="([^"]*)"/g) ?? [];
    const numbers = [...paths, ...polylines].flatMap(value =>
      (value.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)).filter(Number.isFinite);
    const moves = (text.match(/[ML]\s*-?\d/g) ?? []).length;
    return { elements: paths.length + polylines.length, numbers: numbers.length,
      moves, nonEmpty: numbers.length >= 6 && moves > 0 };
  };
  // A new export can have a different timestamp in its STEP header.
  const stepGeometry = bytes => {
    const dataStart = bytes.indexOf(Buffer.from('\nDATA;'));
    assert.ok(dataStart > 0, 'STEP payload has no DATA section');
    return bytes.subarray(dataStart);
  };
  const dialog = checks.nativeSave = {};
  const initialEntries = (await dirEntries(resultDir)).sort();
  dialog.cancel = { panel: await openExport() };
  await saveReport();
  await native('cancel');
  await finishExport();
  assert.deepEqual((await dirEntries(resultDir)).sort(), initialEntries);
  dialog.cancel.passed = true;

  const start = Date.now();
  dialog.firstSave = { panel: await openExport() };
  assert.match(dialog.firstSave.panel.title, /Save file|Datei speichern/);
  const expectedStem = shaft.projectName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').normalize('NFC');
  assert.equal(dialog.firstSave.panel.name.normalize('NFC').replace(/\.step$/i, ''), expectedStem);
  assert.ok(dialog.firstSave.panel.extensions.includes('step'));
  dialog.firstSave.destination = await selectDestination(resultDir, stepFile);
  dialog.firstSave.action = await requestClick('save', true, stepFile, resultDir);
  await saveReport();
  await finishExport();
  const output = await savedBytes(stepFile);
  assert.ok(output.toString('ascii', 0, 20).startsWith('ISO-10303-21;'));
  dialog.firstSave.passed = true;
  checks.step = { source: shaft, elapsedMs: Date.now() - start, modelUnchanged: true,
    bytes: output.length, sha256: sha256(output) };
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
  await saveReport();

  const alternate = path.join(resultDir, 'Zielordner mit Leerzeichen');
  await mkdir(alternate);
  await writeFile(path.join(resultDir, 'Antriebswelle2.step'), 'collision sentinel');
  await checkCase('numberedSuggestionAndCancel', async evidence => {
    evidence.panel = await openExport();
    assert.match(evidence.panel.name, /^Antriebswelle3(?:\.step)?$/i);
    assert.equal(evidence.panel.directory, resultDir);
    await native('cancel');
    await finishExport();
    assert.equal(await readFile(path.join(resultDir, 'Antriebswelle2.step'), 'utf8'), 'collision sentinel');
    assert.ok(!(await readdir(resultDir)).includes('Antriebswelle3.step'));
  });

  await checkCase('unicodeAndAutomaticExtension', async evidence => {
    evidence.panel = await openExport();
    const name = 'Antriebswelle – Größe 1';
    evidence.destination = await selectDestination(alternate, name);
    evidence.action = await requestClick('save', false, name + '.step', alternate);
    await finishExport();
    const saved = await savedBytes(path.join(path.basename(alternate), name + '.step'));
    assert.ok(saved.length > 1000 && saved.toString('ascii', 0, 20).startsWith('ISO-10303-21;'),
      'The Unicode file is not a STEP file');
    evidence.sha256 = sha256(saved);
  });

  const collision = path.join(alternate, 'Vorhanden.step');
  const original = 'Original file that must survive a rejected replacement';
  await writeFile(collision, original);
  for (const [label, operation] of [['rejectOverwrite', 'keep'], ['confirmOverwrite', 'replace']]) {
    await checkCase(label, async evidence => {
      evidence.panel = await openExport();
      evidence.destination = await selectDestination(alternate, path.basename(collision));
      evidence.action = await requestClick('save', false, path.basename(collision), alternate);
      evidence.confirmation = await requestClick(operation);
      if (operation === 'keep') {
        assert.equal(await readFile(collision, 'utf8'), original);
        await native('cancel');
      }
      await finishExport();
      const saved = await readFile(collision);
      if (operation === 'keep') assert.equal(saved.toString('utf8'), original);
      else assert.deepEqual(stepGeometry(saved), stepGeometry(output));
    });
  }

  for (const [format, extension, validate] of [
    ['stl', 'stl', bytes => /^solid /i.test(bytes.toString('ascii', 0, 80)) &&
      /endsolid /i.test(bytes.subarray(-120).toString('ascii'))],
    ['obj', 'zip', (bytes, file) => inspectObj(file).nonEmpty],
    ['gltf', 'gltf', bytes => {
      const parsed = inspectGltf(bytes, 'glTF');
      return parsed.primitives > 0 && parsed.indexed && parsed.positions && parsed.buffers > 0;
    }],
    ['glb', 'glb', bytes => {
      const parsed = inspectGlb(bytes);
      return parsed.primitives > 0 && parsed.indexed && parsed.positions && parsed.binChunkBytes > 0;
    }],
    ['3mf', '3mf', (bytes, file) => {
      const parsed = inspect3mf(file);
      return parsed.nonEmpty && parsed.hasMesh;
    }],
    ['svg', 'svg', bytes => inspectSvg(bytes).nonEmpty],
    ['step-assembly', 'step', bytes => bytes.toString('ascii', 0, 20).startsWith('ISO-10303-21;')],
  ]) {
    await checkCase(format, async evidence => {
      const scope = format === 'step-assembly' ? 'all' : 'selection';
      evidence.scope = scope;
      evidence.panel = await openExport(format, scope);
      assert.ok(evidence.panel.extensions.includes(extension));
      const name = 'Antriebswelle-' + format + '.' + extension;
      evidence.destination = await selectDestination(alternate, name);
      evidence.action = await requestClick('save', false, name, alternate);
      await finishExport();
      const file = path.join(alternate, name);
      const saved = await savedBytes(path.join(path.basename(alternate), name));
      assert.ok(validate(saved, file), 'Unexpected ' + format + ' file contents');
      if (format === 'obj') evidence.parsed = inspectObj(file);
      if (format === 'gltf') evidence.parsed = inspectGltf(saved, 'glTF');
      if (format === 'glb') evidence.parsed = inspectGlb(saved);
      if (format === '3mf') evidence.parsed = inspect3mf(file);
      if (format === 'svg') evidence.parsed = inspectSvg(saved);
      if (format === 'step-assembly') {
        evidence.parsed = {
          bytes: saved.length,
          products: (saved.toString('utf8').match(/PRODUCT\s*\(/g) ?? []).length,
        };
        assert.ok(evidence.parsed.products >= 10, 'STEP assembly lacks product structure');
      }
      evidence.bytes = saved.length;
      evidence.sha256 = sha256(saved);
    });
  }
  await checkCase('stepAssemblyFreeCAD', async evidence => {
    const file = path.join(alternate, 'Antriebswelle-step-assembly.step');
    const sourceParts = await evaluate(`(() => window.__cadTest.getModel().nodes
      .filter(node => node.kind === 'cad' && node.solid && !node.hidden && !node.suppressed)
      .map(node => ({ name: node.name, volume: node.stats.volume })))()`);
    await writeFile(path.join(resultDir, 'assembly-source.json'), JSON.stringify(sourceParts));
    const worker = path.join(resultDir, 'freecad-read-assembly.py');
    await writeFile(worker, `from pathlib import Path
import json, traceback
import FreeCAD
import Part

root = Path(__file__).parent
file = root / 'Zielordner mit Leerzeichen' / 'Antriebswelle-step-assembly.step'
source = json.loads((root / 'assembly-source.json').read_text())
source_volume = sum(entry['volume'] for entry in source)
stage = 'start'
try:
    stage = 'import-assembly'
    import Import
    document = FreeCAD.newDocument()
    Import.insert(str(file), document.Name)
    document.recompute()
    stage = 'collect'
    features = []
    containers = []
    solids = []
    placements = set()
    for obj in document.Objects:
        shape = getattr(obj, 'Shape', None)
        if obj.TypeId == 'App::Part':
            containers.append({'name': obj.Name, 'label': obj.Label, 'type': obj.TypeId})
            continue
        if shape is None or shape.isNull():
            continue
        if obj.TypeId != 'Part::Feature':
            continue
        placed = shape.copy()
        try:
            placed.transformShape(obj.getGlobalPlacement().toMatrix())
        except Exception:
            pass
        features.append({'name': obj.Name, 'label': obj.Label, 'type': obj.TypeId,
                         'base': [round(value, 3) for value in obj.Placement.Base],
                         'rotation': [round(value, 6) for value in obj.Placement.Rotation.Q],
                         'solids': len(placed.Solids)})
        solids.extend(placed.Solids)
        placements.add((tuple(round(value, 3) for value in obj.Placement.Base),
                        tuple(round(value, 6) for value in obj.Placement.Rotation.Q)))
    if not solids:
        stage = 'part-read'
        shape = Part.read(str(file))
        solids = list(shape.Solids)
        features.append({'fallback': 'Part.read'})
    valid = all(solid.isValid() for solid in solids)
    closed = all(solid.isClosed() for solid in solids)
    volume = sum(solid.Volume for solid in solids)
    proof = dict(version='.'.join(FreeCAD.Version()[:3]), stage=stage, valid=valid,
                 closed=closed, solids=len(solids), leafFeatures=len(features),
                 containers=containers, distinctPlacements=len(placements),
                 volumeMm3=volume, sourceVolumeMm3=source_volume,
                 volumeMatches=abs(volume - source_volume) <= max(1e-6, source_volume * 1e-7),
                 sourceParts=len(source), objects=features)
    (root / 'freecad-assembly-result.json').write_text(json.dumps(proof, indent=2))
    assert valid and closed, proof
    assert proof['sourceParts'] == 10, proof
    assert proof['solids'] == 14, proof
    assert proof['leafFeatures'] == 14, proof
    assert proof['closed'], proof
    assert proof['distinctPlacements'] >= 6, proof
    assert proof['volumeMatches'], proof
except Exception:
    (root / 'freecad-assembly-error.txt').write_text(traceback.format_exc())
    raise
`);
    const assemblyLog = (await runFreeCAD({ runtime: { root },
      exe: path.join(root, 'FreeCAD.app/Contents/Resources/bin/freecadcmd'),
      job: resultDir, worker, timeout: 180000 })) ?? '';
    await writeFile(path.join(resultDir, 'freecad-assembly.log'), assemblyLog);
    const assemblyResult = path.join(resultDir, 'freecad-assembly-result.json');
    if (!(await stat(assemblyResult).catch(() => null)))
      throw Error('FreeCAD assembly worker wrote no result: ' +
        (await readFile(path.join(resultDir, 'freecad-assembly-error.txt'), 'utf8').catch(() => assemblyLog)));
    evidence.freecad = JSON.parse(await readFile(assemblyResult, 'utf8'));
    assert.equal(evidence.freecad.sourceParts, 10, 'Unexpected main component count');
    assert.equal(evidence.freecad.solids, 14, 'Unexpected closed solid count');
    assert.equal(evidence.freecad.leafFeatures, 14, 'Unexpected assembly leaf feature count');
    assert.equal(evidence.freecad.closed, true, 'Assembly contains a non-closed solid');
    assert.ok(evidence.freecad.distinctPlacements >= 6, 'Assembly placements are not distinct');
    assert.equal(evidence.freecad.volumeMatches, true, 'Assembly volume does not match the source parts');
  });

  await checkCase('saveProjectAs', async evidence => {
    await evaluate(`(() => {
      globalThis.__formnaroProjectSave = window.__cadTest.actions['save-as']()
        .then(value => ({saved: value?.saved}), error => ({error: error.message}));
    })()`);
    evidence.panel = await waitForPanel();
    assert.match(evidence.panel.title, /Save project|Projekt speichern/);
    const projectFile = 'Schräggetriebe – Kopie.ocad';
    evidence.destination = await selectDestination(alternate, projectFile);
    evidence.action = await requestClick('save', false, projectFile, alternate);
    const result = await evaluate('globalThis.__formnaroProjectSave');
    assert.equal(result.saved, true, result.error);
    const saved = await savedBytes(path.join(path.basename(alternate), projectFile));
    assert.ok(saved.length > 0);
    evidence.roundTrip = await evaluate(`(async () => {
      const app = window.__cadTest;
      const before = app.getModel();
      const bytes = Uint8Array.from(atob(${JSON.stringify(saved.toString('base64'))}), c => c.charCodeAt(0));
      await app.openFile(new File([bytes], ${JSON.stringify(projectFile)}));
      await app.settled();
      const after = app.getModel();
      const summarize = model => ({ parts: model.nodes.map(n => [n.id, n.name]),
        joints: model.joints.joints.map(j => [j.id, j.value]), couplings: model.joints.gears });
      return { equal: JSON.stringify(summarize(before)) === JSON.stringify(summarize(after)), parts: after.nodes.length };
    })()`, 120000);
    assert.deepEqual(evidence.roundTrip, {equal: true, parts: 10});
    evidence.bytes = saved.length;
  });

  assert.ok(!(await dirEntries(resultDir)).some(name => path.basename(name).startsWith('.formnaro-')),
    'An incomplete export left temporary files behind.');
  assert.deepEqual(await readFile(path.join(resultDir, stepFile)), output, 'Later exports changed the validated STEP');
  assert.equal(exceptions.length, 0, 'Unexpected renderer errors');
  assert.ok(Object.values(dialog).every(test => test.passed), 'One or more native save cases failed');
  await requestClick('quit');
  await waitFor(() => xcui.exitCode !== null || xcui.signalCode !== null, 30000, 'XCUITest to finish');
  assert.equal(xcui.exitCode, 0, 'XCUITest did not finish cleanly');
  report.ok = true;
} catch (error) {
  report.error = error.stack;
  process.exitCode = 1;
} finally {
  if (xcui?.exitCode === null && xcui.signalCode === null) xcui.kill();
  mainSocket?.close();
  socket?.close();
  if (processHandle?.pid && processHandle.exitCode === null && processHandle.signalCode === null) {
    try { process.kill(-processHandle.pid, 'SIGKILL'); } catch {}
  }
  report.rendererExceptions = exceptions;
  report.console = consoleMessages.slice(-60);
  await saveReport();
  console.log(JSON.stringify(report, null, 2));
}

// Focused OBJ diagnosis for the unchanged r1 package.  Each invocation runs
// exactly one scenario in a fresh process so a wedged export cannot hide the
// next case.  Diagnostics are installed in the test renderer/main process only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import {
  waitFor,
  startApp,
  startUi,
  installMainDiagnostics,
  mainDiagnostics,
} from './macos-r1-native-harness.mjs';

const [bundleDir, resultDir, driverPath, xcuiProject, uiDir, mode] = process.argv
  .slice(2)
  .map((value, index) => (index < 5 ? path.resolve(value) : value));
assert(bundleDir && resultDir && driverPath && xcuiProject && uiDir && mode, 'Pass package, evidence, driver, UI project, UI dir and mode.');
assert.equal(process.platform, 'darwin');
assert.equal(process.arch, 'arm64');
assert.ok(['obj-first', 'stl-then-obj', 'obj-cube', 'controller-obj'].includes(mode), 'Unknown mode ' + mode);
await mkdir(resultDir, { recursive: true });

const report = { ok: false, mode, platform: process.platform, architecture: process.arch, phases: {} };
const checks = report.phases;
const saveReport = () => writeFile(path.join(resultDir, 'result.json'), JSON.stringify(report, null, 2));
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const needsPanel = mode !== 'controller-obj';

let app, ui;
const panelSerial = { value: 0 };
const native = async (...args) =>
  JSON.parse(await app.main.evaluate(`globalThis.__formnaroSavePanelTest(...${JSON.stringify(args)})`, 20000));
const waitForPanel = async (timeout = 120000) => {
  const started = Date.now();
  const panel = await waitFor(async () => {
    const current = await native('inspect');
    return current?.visible && current.serial > panelSerial.value && current;
  }, timeout, 'a new macOS save panel').catch(async (error) => {
    error.phase = 'save-panel';
    error.elapsedMs = Date.now() - started;
    throw error;
  });
  panelSerial.value = panel.serial;
  return panel;
};

const installRendererDiagnostics = () =>
  app.page.evaluate(`(() => {
    const app = window.__cadTest;
    if (!window.__formnaroDiag) {
      window.__formnaroDiag = { t0: performance.now(), events: [], lastState: '' };
      const push = (name, data = {}) => window.__formnaroDiag.events.push({
        ms: Math.round(performance.now() - window.__formnaroDiag.t0), name, ...data });
      window.__formnaroDiagPush = push;
      const controller = app.controller;
      const original = controller.exportModel.bind(controller);
      controller.exportModel = async (options = {}) => {
        push('controller-enter', { format: options.format, revision: controller.revision(),
          ids: Array.isArray(options.ids) ? options.ids.length : null, quality: options.quality });
        try {
          const result = await original(options);
          push('controller-result', { format: options.format,
            bytes: result?.data?.length ?? result?.data?.byteLength ?? null,
            extension: result?.extension, mime: result?.mime });
          return result;
        } catch (error) {
          push('controller-error', { format: options.format, message: error?.message, code: error?.code });
          throw error;
        }
      };
      window.__formnaroDiagPoll = setInterval(() => {
        const state = controller.state();
        const current = { busy: state.busy, running: state.worker.running,
          generation: state.worker.generation, loaded: state.worker.loaded,
          heapBytes: state.worker.heapBytes, retirements: state.worker.retirements };
        const text = JSON.stringify(current);
        if (text !== window.__formnaroDiag.lastState) {
          window.__formnaroDiag.lastState = text;
          push('worker-state', current);
        }
      }, 250);
    }
    return true;
  })()`);

const diagEvents = () => app.page.evaluate('window.__formnaroDiag?.events ?? []', 20000);
const clickExport = async (format) => {
  const before = await app.page.evaluate(`(() => {
    const state = { modelLength: window.__cadTest.serialize().length, undo: window.__cadTest.undoDepth(),
      selection: window.__cadTest.selection().map(value => value.rootId) };
    window.__cadTest.actions.export();
    const format = document.getElementById('export-format');
    format.value = ${JSON.stringify(format)};
    if (!format.value) throw Error('Export format missing');
    format.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('export-scope').value = 'selection';
    return { ...state, format: format.value, scope: document.getElementById('export-scope').value,
      deflection: document.getElementById('export-deflection').value,
      angle: document.getElementById('export-angle').value, modal: document.getElementById('modal').open };
  })()`);
  await waitFor(
    () => app.page.evaluate("!document.getElementById('export-confirm').disabled"),
    10000,
    'the export confirm button',
  );
  await app.page.evaluate("document.getElementById('export-confirm').click()");
  return before;
};
const domState = () =>
  app.page.evaluate(`({ status: document.getElementById('export-status')?.textContent ?? null,
    toast: document.getElementById('toast')?.textContent ?? null,
    toastVisible: document.getElementById('toast')?.style.display ?? null,
    modal: !!document.getElementById('modal')?.open,
    modalTitle: document.getElementById('modal-title')?.textContent ?? null })`, 20000);
const controllerState = () => app.page.evaluate('window.__cadTest.controller.state()', 20000);

const firstMissingSignal = (evidence) => {
  const events = evidence.events ?? [];
  const start = events.map((event) => event.name).lastIndexOf('controller-enter');
  if (start < 0) return 'export click never reached controller.exportModel';
  const current = events.slice(start);
  if (!current.some((event) => ['controller-result', 'controller-error'].includes(event.name)))
    return 'controller.exportModel / CAD worker never produced a reply';
  if (current.some((event) => event.name === 'controller-error'))
    return 'controller.exportModel rejected: ' + (current.find((event) => event.name === 'controller-error').message ?? 'unknown');
  if (!evidence.main.some((event) => event.event === 'showSaveDialog-enter'))
    return 'worker result existed but preload saveFile never reached electron dialog.showSaveDialog';
  if (!evidence.panel)
    return 'dialog.showSaveDialog was entered but no NSSavePanel became visible to the process';
  return 'panel opened but the native save click/publication did not finish';
};

async function prepareGearbox() {
  const resources = path.join(bundleDir, 'Formnaro.app/Contents/Resources');
  const bytes = await readFile(path.join(resources, 'examples', 'schraeggetriebe-6zu1.ocad'));
  const gearbox = await app.page.evaluate(`(async () => {
    const app = window.__cadTest;
    const input = Uint8Array.from(atob(${JSON.stringify(bytes.toString('base64'))}), c => c.charCodeAt(0));
    const started = performance.now();
    await app.openFile(new File([input], 'schraeggetriebe-6zu1.ocad'));
    await app.settled();
    const model = app.getModel();
    return { elapsedMs: performance.now() - started, parts: model.nodes.length,
      joints: model.joints.joints.length, couplings: model.joints.gears.length };
  })()`, 240000);
  assert.deepEqual([gearbox.parts, gearbox.joints, gearbox.couplings], [10, 3, 2]);
  checks.gearbox = gearbox;
  const pose = await app.page.evaluate(`(async () => {
    const app = window.__cadTest;
    const joint = app.getModel().joints.joints.find(item => item.id === 'gear-joint-0');
    app.select([{ rootId: joint.childId, path: [] }]);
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
    const model = app.getModel();
    return model.joints.joints.map(item => Math.round(item.value));
  })()`, 100000);
  assert.deepEqual(pose, [120, -60, 20]);
  checks.pose = pose;
  return app.page.evaluate(`(() => {
    const app = window.__cadTest, model = app.getModel();
    const node = model.nodes.find(node => node.id === model.joints.joints.find(j => j.id === 'gear-joint-0').childId);
    app.select([{ rootId: node.id, path: [] }]);
    return { name: node.name, id: node.id, stats: node.stats, projectName: model.name };
  })()`);
}

async function prepareCube() {
  checks.reset = await app.page.evaluate(`(async () => {
    const app = window.__cadTest;
    await app.resetProject();
    await app.settled();
    await app.execute({ kind: 'create', recipe: { type: 'box', size: [20, 20, 20] },
      options: { id: 'small-box', transform: [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1] } });
    await app.settled();
    const model = app.getModel();
    const node = model.nodes.find(node => node.id === 'small-box');
    if (!node) throw Error('Small box was not created');
    app.select([{ rootId: node.id, path: [] }]);
    return { parts: model.nodes.length, id: node.id, name: node.name, stats: node.stats };
  })()`, 180000);
  return checks.reset;
}

async function savePanelFile(directory, name, extension, knownPanel) {
  const panel = knownPanel ?? (await waitForPanel());
  checks.panel = panel;
  assert.ok(panel.extensions.includes(extension), 'panel filter is ' + JSON.stringify(panel.extensions));
  await native('set', directory, name);
  await waitFor(async () => {
    const current = await native('inspect');
    return (
      current?.name.normalize('NFC') === name.normalize('NFC') &&
      current?.directory.normalize('NFC') === directory.normalize('NFC') &&
      current
    );
  }, 8000, 'the native filename and destination');
  const action = await ui.click('save', { screenshot: true, name, directory });
  checks.saveAction = action;
  await waitFor(
    () => app.page.evaluate("!document.getElementById('modal').open"),
    90000,
    'the export to finish after the native click',
  );
  await app.page.evaluate('window.__cadTest.settled()', 120000);
  const file = path.join(directory, name);
  await waitFor(() => stat(file).catch((error) => (error.code === 'ENOENT' ? false : Promise.reject(error))), 20000, name);
  return readFile(file);
}

function inspectObjZip(zipPath, extractDir) {
  execFileSync('unzip', ['-o', '-q', zipPath, '-d', extractDir], { stdio: 'pipe' });
  const obj = readFile(path.join(extractDir, 'model.obj'), 'utf8');
  const mtl = readFile(path.join(extractDir, 'model.mtl'), 'utf8');
  return Promise.all([obj, mtl]).then(([objText, mtlText]) => {
    const vertices = (objText.match(/^v /gm) ?? []).length;
    const faces = (objText.match(/^f /gm) ?? []).length;
    const maxIndex = Math.max(
      0,
      ...(objText.match(/^f (\d+) (\d+) (\d+)$/gm) ?? []).flatMap((line) =>
        line.split(' ').slice(1).map(Number),
      ),
    );
    return {
      entries: execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' }).trim().split('\n'),
      objBytes: Buffer.byteLength(objText),
      mtlBytes: Buffer.byteLength(mtlText),
      vertices,
      faces,
      maxIndex,
      mtllib: /^mtllib model\.mtl$/m.test(objText),
      materials: (mtlText.match(/^newmtl /gm) ?? []).length,
      usesMaterials: (objText.match(/^usemtl /gm) ?? []).length,
      geometryNonEmpty: vertices > 0 && faces > 0 && maxIndex <= vertices,
    };
  });
}

try {
  const build = JSON.parse(await readFile(path.join(bundleDir, 'BUILD-MACOS.json'), 'utf8'));
  assert.ok(['r1', 'r2', 'r3'].includes(build.revision), 'unexpected revision ' + build.revision);
  assert.equal(build.arch, 'arm64');
  checks.package = { version: build.version, revision: build.revision, architecture: build.arch };

  app = await startApp({ bundleDir, resultDir, logName: 'Formnaro-' + mode + '.log' });
  await waitFor(() => app.page.evaluate('window.__cadReady === true'), 150000, 'the CAD start screen');
  await app.navigateToTest();
  await installMainDiagnostics(app.main);
  if (needsPanel) {
    await app.main.evaluate(
      `globalThis.__formnaroSavePanelTest = process.getBuiltinModule('module')
        .createRequire(process.execPath)(${JSON.stringify(driverPath)}); true`,
      10000,
    );
    ui = await startUi({
      xcuiProject,
      uiDir,
      logPath: path.join(resultDir, 'XCUITest.log'),
      resultBundle: path.join(path.dirname(xcuiProject), 'ui-result.xcresult'),
    });
  }
  await installRendererDiagnostics();

  let subject;
  if (mode === 'obj-cube') subject = await prepareCube();
  else subject = await prepareGearbox();
  checks.subject = subject;
  await saveReport();

  const exportStart = Date.now();
  if (mode === 'controller-obj') {
    checks.probe = await app.page.evaluate(`(() => {
      window.__formnaroControllerProbe = { done: false, started: performance.now() };
      (async () => {
        try {
          const app = window.__cadTest;
          const result = await app.controller.exportModel({ format: 'obj', ids: [${JSON.stringify(
            subject.id,
          )}], quality: { deflection: 0.01, angleDegrees: 5 } });
          const data = result.data;
          const digest = await crypto.subtle.digest('SHA-256', data);
          window.__formnaroControllerProbe = { done: true, ok: true,
            elapsedMs: performance.now() - window.__formnaroControllerProbe.started,
            bytes: data.length, extension: result.extension, mime: result.mime,
            sha256: [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join(''),
            head: [...data.slice(0, 4)], hasObj: new TextDecoder().decode(data).includes('.obj') };
        } catch (error) {
          window.__formnaroControllerProbe = { done: true, ok: false,
            elapsedMs: performance.now() - window.__formnaroControllerProbe.started,
            message: error?.message, code: error?.code, stack: error?.stack };
        }
      })();
      return true;
    })()`);
    const probe = await waitFor(
      async () => {
        const value = await app.page.evaluate('window.__formnaroControllerProbe', 20000);
        return value?.done ? value : undefined;
      },
      150000,
      'the direct controller OBJ export',
    ).catch(async () => ({
      done: false,
      timeout: true,
      events: await diagEvents(),
      state: await controllerState(),
    }));
    checks.controller = probe;
    report.firstMissingSignal = probe.ok
      ? null
      : probe.timeout
        ? 'direct controller OBJ export did not settle'
        : 'direct controller OBJ export failed: ' + (probe.message ?? 'unknown');
  } else {
    if (mode === 'stl-then-obj') {
      const alternate = path.join(resultDir, 'kontrolle');
      await mkdir(alternate, { recursive: true });
      checks.controlStl = { click: await clickExport('stl') };
      const stl = await savePanelFile(alternate, 'Kontrolle.stl', 'stl');
      checks.controlStl.bytes = stl.length;
      checks.controlStl.sha256 = sha256(stl);
      checks.controlStl.valid = /^solid /i.test(stl.toString('ascii', 0, 80));
      assert.ok(checks.controlStl.valid, 'STL control is invalid');
      await saveReport();
    }

    const alternate = path.join(resultDir, 'ausgabe');
    await mkdir(alternate, { recursive: true });
    checks.click = await clickExport('obj');
    checks.startedAt = new Date().toISOString();
    await saveReport();
    let panel = null;
    try {
      panel = await waitForPanel(120000);
    } catch (error) {
      checks.panelError = error.message;
    }
    checks.panel = panel;
    checks.eventsAtPanel = await diagEvents();
    checks.domAtPanelOrTimeout = await domState();
    checks.mainAtPanelOrTimeout = await mainDiagnostics(app.main);
    if (!panel) {
      checks.stateAtTimeout = await controllerState();
      report.firstMissingSignal = firstMissingSignal({
        events: checks.eventsAtPanel,
        main: checks.mainAtPanelOrTimeout,
        panel: null,
      });
      await saveReport();
      await native('cancel');
      await app.page.evaluate("document.getElementById('modal')?.close()");
    } else {
      const name = 'Antriebswelle-obj.zip';
      const output = await savePanelFile(alternate, name, 'zip', panel);
      checks.saved = { name, bytes: output.length, sha256: sha256(output),
        firstBytes: [...output.subarray(0, 4)] };
      checks.obj = await inspectObjZip(path.join(alternate, name), path.join(resultDir, 'obj-inhalt'));
      assert.ok(checks.obj.geometryNonEmpty, 'OBJ geometry is empty or has invalid indices');
      assert.ok(checks.obj.mtllib && checks.obj.materials > 0, 'OBJ/MTL reference is missing');
      checks.elapsedMs = Date.now() - exportStart;
      report.firstMissingSignal = null;
    }
  }

  checks.exceptions = app.page.exceptions;
  checks.console = app.page.consoleMessages.slice(-80);
  report.ok =
    report.firstMissingSignal === null &&
    (mode === 'controller-obj'
      ? checks.controller?.ok === true
      : checks.obj?.geometryNonEmpty === true);
} catch (error) {
  report.error = error.stack;
  report.firstMissingSignal = report.firstMissingSignal ?? 'harness error before a phase result';
  try {
    checks.exceptions = app?.page?.exceptions;
    checks.console = app?.page?.consoleMessages.slice(-80);
    checks.domAtError = await domState();
    checks.eventsAtError = await diagEvents();
    checks.stateAtError = await controllerState();
    checks.mainAtError = await mainDiagnostics(app.main);
  } catch {}
} finally {
  try {
    ui?.kill();
  } catch {}
  try {
    await app?.close();
  } catch {}
  await saveReport();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

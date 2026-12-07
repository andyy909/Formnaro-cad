// Regular Save-As/Open roundtrip for .ocad and .fnpack on the unchanged r1
// package. The native macOS panel is driven by XCUITest; the second launch
// uses a new process and a removed application profile.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import {
  waitFor,
  startApp,
  startUi,
  installMainDiagnostics,
  mainDiagnostics,
} from './macos-r1-native-harness.mjs';

const [bundleDir, resultDir, driverPath, openDriverPath, xcuiProject, uiDir, mode] = process.argv
  .slice(2)
  .map((value, index) => (index < 6 ? path.resolve(value) : value));
assert(
  bundleDir && resultDir && driverPath && openDriverPath && xcuiProject && uiDir && mode,
  'Pass package, evidence, save driver, open driver, UI project, UI dir and mode.',
);
assert.equal(process.platform, 'darwin');
assert.ok(['arm64', 'x64'].includes(process.arch), 'unexpected runner architecture ' + process.arch);
assert.ok(['ocad', 'fnpack'].includes(mode), 'Unknown mode ' + mode);
await mkdir(resultDir, { recursive: true });

const bundleName = path.basename(bundleDir);
const resources = path.join(bundleDir, 'Formnaro.app/Contents/Resources');
const profile = path.join(process.env.HOME, 'Library', 'Application Support', 'offlinecad');
setTimeout(() => {
  console.error('Formnaro test watchdog expired');
  process.exit(1);
}, Number(process.env.FORMNARO_TEST_TIMEOUT_MS || 3600000)).unref();
const report = { ok: false, mode, platform: process.platform, architecture: process.arch, checks: {} };
const checks = report.checks;
const saveReport = () => writeFile(path.join(resultDir, 'result.json'), JSON.stringify(report, null, 2));
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const destinationDir = path.join(resultDir, 'ziel');
await mkdir(destinationDir, { recursive: true });

let app, ui, phase = 1;
const saveSerial = { value: 0 }, openSerial = { value: 0 };
const nativeSave = async (...args) =>
  JSON.parse(await app.main.evaluate(`globalThis.__formnaroSavePanelTest(...${JSON.stringify(args)})`, 20000));
const nativeOpen = async (...args) =>
  JSON.parse(await app.main.evaluate(`globalThis.__formnaroOpenPanelTest(...${JSON.stringify(args)})`, 20000));
const waitForSavePanel = async (timeout = 60000) => {
  const panel = await waitFor(async () => {
    const current = await nativeSave('inspect');
    return current?.visible && current.serial > saveSerial.value && current;
  }, timeout, 'a new native save panel');
  saveSerial.value = panel.serial;
  return panel;
};
const waitForOpenPanel = async (timeout = 60000) => {
  const panel = await waitFor(async () => {
    const current = await nativeOpen('inspect');
    return current?.visible && current.serial > openSerial.value && current;
  }, timeout, 'a new native open panel');
  openSerial.value = panel.serial;
  return panel;
};

const summarize = () =>
  app.page.evaluate(`(() => {
    const app = window.__cadTest, model = app.getModel();
    const nodes = (model.nodes ?? []).map(node => ({
      id: node.id, name: node.name, kind: node.kind,
      stats: node.stats ? { volume: node.stats.volume, solids: node.stats.solids,
        bounds: node.stats.bounds } : null,
      brepFormat: node.brep?.format ?? null,
      geometryRef: node.brep?.format === 'Formnaro-GeometryRef',
      hidden: !!node.hidden, suppressed: !!node.suppressed,
    }));
    return { name: model.name ?? null, revision: app.controller.revision(), parts: nodes.length, nodes,
      joints: (model.joints?.joints ?? []).map(joint => ({ id: joint.id, value: joint.value,
        parentId: joint.parentId, childId: joint.childId })),
      gears: model.joints?.gears ?? [],
      pack: app.packFiles.state(model), active: app.activeProjectFile() };
  })()`, 60000);

const domState = () =>
  app.page.evaluate(`({ modal: !!document.getElementById('modal')?.open,
    title: document.getElementById('modal-title')?.textContent,
    toast: document.getElementById('toast')?.textContent,
    saveState: document.getElementById('save-state')?.textContent })`, 20000);

const closeApp = async ({ graceful = true } = {}) => {
  const evidence = { gracefulRequested: graceful };
  try {
    if (graceful)
      await app.main.evaluate(
        "process.mainModule.require('electron').app.quit(); true",
        10000,
      );
    await waitFor(
      () => app.child.exitCode !== null || app.child.signalCode !== null,
      12000,
      'the app to exit',
    ).catch(() => {});
    evidence.exitCode = app.child.exitCode;
    evidence.signalCode = app.child.signalCode;
    if (app.child.exitCode === null && app.child.signalCode === null) {
      app.child.kill('SIGTERM');
      await waitFor(
        () => app.child.exitCode !== null || app.child.signalCode !== null,
        8000,
        'the app to exit after SIGTERM',
      ).catch(() => {});
      evidence.termSignal = app.child.signalCode;
    }
    if (app.child.exitCode === null && app.child.signalCode === null) {
      app.child.kill('SIGKILL');
      evidence.sigkill = true;
      await waitFor(
        () => app.child.exitCode !== null || app.child.signalCode !== null,
        8000,
        'the app to exit after SIGKILL',
      ).catch(() => {});
    }
  } finally {
    evidence.finalExitCode = app.child.exitCode;
    evidence.finalSignal = app.child.signalCode;
    app.child.removeAllListeners?.();
    app.page.close();
    app.main.close();
  }
  return evidence;
};

async function launch(phaseName) {
  const current = await startApp({
    bundleDir,
    resultDir,
    logName: 'Formnaro-' + phaseName + '.log',
  });
  await waitFor(() => current.page.evaluate('window.__cadReady === true'), 150000, 'the CAD start screen');
  await current.navigateToTest();
  await installMainDiagnostics(current.main);
  await current.main.evaluate(
    `globalThis.__formnaroSavePanelTest = process.getBuiltinModule('module')
      .createRequire(process.execPath)(${JSON.stringify(driverPath)});
     globalThis.__formnaroOpenPanelTest = process.getBuiltinModule('module')
      .createRequire(process.execPath)(${JSON.stringify(openDriverPath)}); true`,
    10000,
  );
  const uiHandle = await startUi({
    xcuiProject,
    uiDir,
    logPath: path.join(resultDir, 'XCUITest-' + phaseName + '.log'),
    resultBundle: path.join(path.dirname(xcuiProject), 'ui-result-' + phaseName + '.xcresult'),
  });
  return { app: current, ui: uiHandle };
}

async function loadGearbox() {
  const bytes = await readFile(path.join(resources, 'examples', 'schraeggetriebe-6zu1.ocad'));
  const gearbox = await app.page.evaluate(`(async () => {
    const app = window.__cadTest;
    const input = Uint8Array.from(atob(${JSON.stringify(bytes.toString('base64'))}), c => c.charCodeAt(0));
    await app.openFile(new File([input], 'schraeggetriebe-6zu1.ocad'));
    await app.settled();
    const model = app.getModel();
    return { parts: model.nodes.length, joints: model.joints.joints.length,
      couplings: model.joints.gears.length };
  })()`, 240000);
  assert.deepEqual([gearbox.parts, gearbox.joints, gearbox.couplings], [10, 3, 2]);
  checks.gearboxInput = gearbox;
}

async function setJoint(value) {
  const pose = await app.page.evaluate(`(async () => {
    const app = window.__cadTest;
    const joint = app.getModel().joints.joints.find(item => item.id === 'gear-joint-0');
    app.select([{ rootId: joint.childId, path: [] }]);
    app.actions.joints();
    await new Promise(resolve => setTimeout(resolve, 500));
    const input = document.querySelector('#joint-motion input[data-joint-id="gear-joint-0"]');
    input.value = ${JSON.stringify(String(value))};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 400));
    document.getElementById('joint-apply').click();
    for (let attempt = 0; attempt < 600 && app.jointsUI.state(); attempt++)
      await new Promise(resolve => setTimeout(resolve, 100));
    await app.settled();
    return app.getModel().joints.joints.map(item => Math.round(item.value));
  })()`, 100000);
  assert.deepEqual(pose.slice(0, 1), [value]);
  return pose;
}

async function saveProjectOcad() {
  const file = path.join(destinationDir, 'Formnaro-R1-Roundtrip.ocad');
  await app.page.evaluate(`(() => {
    globalThis.__formnaroSaveProject = window.__cadTest.actions['save-as']()
      .then(value => ({ saved: value?.saved === true, file: value?.file ?? null, error: null }),
        error => ({ saved: false, error: error?.message }));
  })()`);
  const panel = await waitForSavePanel();
  checks.savePanel = panel;
  checks.savePanelTitle = panel.title;
  await nativeSave('set', destinationDir, path.basename(file));
  await waitFor(async () => {
    const current = await nativeSave('inspect');
    return current?.name.normalize('NFC') === path.basename(file).normalize('NFC') &&
      current?.directory.normalize('NFC') === destinationDir.normalize('NFC') && current;
  }, 8000, 'the native project filename');
  checks.saveAction = await ui.click('save', {
    screenshot: true,
    name: path.basename(file),
    directory: destinationDir,
  });
  const result = await app.page.evaluate('globalThis.__formnaroSaveProject', 120000);
  assert.equal(result.saved, true, result.error);
  await waitFor(() => stat(file).catch((error) => (error.code === 'ENOENT' ? false : Promise.reject(error))), 20000, 'the project file');
  checks.savedFile = file;
  return file;
}

async function saveProjectFnpack() {
  const file = path.join(destinationDir, 'Formnaro-R1-Roundtrip.fnpack');
  await app.page.evaluate("window.__cadTest.actions.projects(); true");
  await waitFor(
    () => app.page.evaluate("!!document.getElementById('projects-save-pack')"),
    30000,
    'the .fnpack save button in the project dialog',
  );
  checks.packButton = await app.page.evaluate(
    "document.getElementById('projects-save-pack')?.textContent ?? null",
  );
  await app.page.evaluate("document.getElementById('projects-save-pack').click(); true");
  const panel = await waitForSavePanel();
  checks.savePanel = panel;
  checks.savePanelTitle = panel.title;
  await nativeSave('set', destinationDir, path.basename(file));
  await waitFor(async () => {
    const current = await nativeSave('inspect');
    return current?.name.normalize('NFC') === path.basename(file).normalize('NFC') &&
      current?.directory.normalize('NFC') === destinationDir.normalize('NFC') && current;
  }, 8000, 'the native package filename');
  checks.saveAction = await ui.click('save', {
    screenshot: true,
    name: path.basename(file),
    directory: destinationDir,
  });
  await waitFor(
    () => app.page.evaluate(
      `(() => { const file = window.__cadTest.activeProjectFile();
        return !!file?.path && file.path.toLowerCase().endsWith('.fnpack'); })()`,
    ),
    180000,
    'the saved .fnpack project state',
  );
  await waitFor(() => stat(file).catch((error) => (error.code === 'ENOENT' ? false : Promise.reject(error))), 20000, 'the package file');
  checks.savedFile = file;
  return file;
}

async function openSavedProject(file) {
  await app.page.evaluate(`(() => {
    globalThis.__formnaroOpenProject = window.__cadTest.openProject()
      .then(value => ({ opened: value === true }), error => ({ opened: false, error: error?.message }));
  })()`);
  const panel = await waitForOpenPanel();
  checks.openPanel = panel;
  checks.openPanelTitle = panel.title;
  checks.openAction = await ui.click('open', {
    screenshot: true,
    name: path.basename(file),
    path: file,
  });
  const result = await app.page.evaluate('globalThis.__formnaroOpenProject', 240000);
  assert.equal(result.opened, true, result.error);
  await app.page.evaluate('window.__cadTest.settled()', 240000);
}

function compare(before, after, { requireBlocks = false } = {}) {
  const issues = [];
  if (before.parts !== after.parts) issues.push('part count ' + before.parts + ' != ' + after.parts);
  const beforeById = new Map(before.nodes.map((node) => [node.id, node]));
  for (const node of after.nodes) {
    const original = beforeById.get(node.id);
    if (!original) {
      issues.push('unexpected node ' + node.id);
      continue;
    }
    if (original.name !== node.name) issues.push('name changed for ' + node.id);
    if (original.stats && node.stats) {
      if (Math.abs(original.stats.volume - node.stats.volume) > 1e-6)
        issues.push('volume changed for ' + node.id + ': ' + original.stats.volume + ' != ' + node.stats.volume);
      for (const face of ['min', 'max'])
        for (let axis = 0; axis < 3; axis++) {
          const a = original.stats.bounds?.[face]?.[axis], b = node.stats.bounds?.[face]?.[axis];
          if (!(Math.abs(a - b) <= 1e-6))
            issues.push('bounds changed for ' + node.id + ' ' + face + axis + ': ' + a + ' != ' + b);
        }
    } else if (!!original.stats !== !!node.stats) {
      issues.push('geometry statistics missing after load for ' + node.id);
    }
  }
  if (JSON.stringify(before.joints) !== JSON.stringify(after.joints))
    issues.push('joint values/ids differ');
  if (JSON.stringify(before.gears) !== JSON.stringify(after.gears))
    issues.push('couplings differ');
  if (requireBlocks) {
    if (!after.nodes.some((node) => node.geometryRef))
      issues.push('no package-bound geometry reference after loading the .fnpack');
    if (!(after.pack.geometryBlocks > 0)) issues.push('package reports no geometry blocks');
    if (after.pack.geometryBlocks !== after.pack.residentGeometryBlocks)
      issues.push('not all package geometry blocks were read');
  }
  return { equal: issues.length === 0, issues };
}

function parseFnpack(bytes) {
  assert.ok(bytes.subarray(0, 8).equals(Buffer.from('FNPACK\r\n')), 'FNPACK magic missing');
  const indexLength = bytes.readUInt32LE(12);
  const indexBytes = bytes.subarray(64, 64 + indexLength);
  const digest = sha256(indexBytes);
  assert.equal(digest, bytes.subarray(16, 48).toString('hex'), 'package index hash mismatch');
  const index = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(indexBytes));
  const referenced = new Set();
  const walk = (value) => {
    if (!value || typeof value !== 'object') return;
    if (value.format === 'Formnaro-GeometryRef') {
      referenced.add(value.sha256);
      return;
    }
    for (const child of Object.values(value)) walk(child);
  };
  walk(index.project);
  const base = 64 + indexLength;
  let offset = 0;
  const blocks = index.blocks.map((block) => {
    assert.equal(block.offset, offset, 'package block offset is not contiguous');
    const payload = bytes.subarray(base + offset, base + offset + block.bytes);
    assert.equal(sha256(payload), block.sha256, 'package block hash mismatch');
    offset += block.bytes;
    return { kind: block.kind, bytes: block.bytes, sha256: block.sha256 };
  });
  assert.equal(base + offset, bytes.length, 'package size does not match the index');
  return {
    format: index.format,
    version: index.version,
    projectFormat: index.project?.format,
    projectVersion: index.project?.version,
    nodes: index.project?.nodes?.length ?? 0,
    blocks,
    referencedBlocks: referenced.size,
    allBlocksReferenced: referenced.size === blocks.length,
    indexSha256: digest,
    bytes: bytes.length,
  };
}

try {
  assert.equal(bundleName.includes('r1'), true);
  const build = JSON.parse(await readFile(path.join(bundleDir, 'BUILD-MACOS.json'), 'utf8'));
  assert.equal(build.arch, process.env.FORMNARO_PACKAGE_ARCH || process.arch,
    'package architecture must match the expectation');
  checks.package = { version: build.version, revision: build.revision, architecture: build.arch, bundle: bundleName };

  // ---- phase 1: fresh process, edit, regular Save As through the native panel
  await rm(profile, { recursive: true, force: true });
  ({ app, ui } = await launch('save'));
  await loadGearbox();
  checks.poseBefore = await setJoint(45);
  if (mode === 'fnpack') {
    checks.bodyChange = await app.page.evaluate(`(async () => {
      const app = window.__cadTest;
      await app.execute({ kind: 'create', recipe: { type: 'cylinder', size: [8, 8, 20] },
        options: { id: 'pack-body', transform: [1,0,0,0,0,1,0,0,0,0,1,0,60,0,0,1] } });
      await app.settled();
      const model = app.getModel();
      return { parts: model.nodes.length, added: model.nodes.some(node => node.id === 'pack-body') };
    })()`, 180000);
    assert.equal(checks.bodyChange.parts, 11);
    assert.equal(checks.bodyChange.added, true);
  }
  checks.before = await summarize();
  await saveReport();
  const savedFile = mode === 'ocad' ? await saveProjectOcad() : await saveProjectFnpack();
  const savedBytes = await readFile(savedFile);
  const savedStat = await stat(savedFile);
  checks.file = {
    path: savedFile,
    bytes: savedBytes.length,
    sha256: sha256(savedBytes),
    mtimeMs: savedStat.mtimeMs,
    mode: mode === 'ocad' ? 0o644 : undefined,
  };
  if (mode === 'fnpack') checks.packageFile = parseFnpack(savedBytes);
  checks.afterSave = await summarize();
  checks.saveToast = (await domState()).toast;
  checks.saveDidNotChangeModel =
    JSON.stringify(checks.before.nodes) === JSON.stringify(checks.afterSave.nodes) &&
    JSON.stringify(checks.before.joints) === JSON.stringify(checks.afterSave.joints);
  assert.equal(checks.saveDidNotChangeModel, true, 'Saving changed the model');
  await saveReport();
  checks.shutdown = await closeApp();
  try { await ui.finish(); } catch {}
  ui = null;
  app = null;

  // ---- phase 2: new process, removed profile, no original input file
  await rm(profile, { recursive: true, force: true });
  const hiddenExample = path.join(resources, 'examples', 'schraeggetriebe-6zu1.ocad');
  const hiddenTarget = hiddenExample + '.hidden-for-roundtrip';
  let exampleMoved = false;
  if (mode === 'fnpack') {
    await rename(hiddenExample, hiddenTarget);
    exampleMoved = true;
    checks.exampleHidden = true;
  }
  try {
    ({ app, ui } = await launch('open'));
    checks.profile = { path: profile, existedBeforeLaunch: false };
    checks.beforeOpen = await summarize();
    await openSavedProject(savedFile);
    checks.afterOpen = await summarize();
    checks.openProof = {
      activeProjectFile: checks.afterOpen.active,
      revision: checks.afterOpen.revision,
      loadedParts: checks.afterOpen.parts,
    };
    checks.comparison = compare(checks.before, checks.afterOpen, {
      requireBlocks: mode === 'fnpack',
    });
    if (mode === 'fnpack') {
      checks.afterOpenStep = await app.page.evaluate(`(async () => {
        const result = await window.__cadTest.controller.exportModel({ format: 'step' });
        return { bytes: result.data.length, extension: result.extension };
      })()`, 180000);
      checks.afterOpenPack = await app.page.evaluate(
        'window.__cadTest.packFiles.state(window.__cadTest.getModel())',
        20000,
      );
      checks.afterOpen = await summarize();
      checks.comparison = compare(checks.before, checks.afterOpen, { requireBlocks: true });
      assert.ok(checks.afterOpenStep.bytes > 1000, 'STEP probe after package load is empty');
      assert.ok(checks.afterOpenPack.residentGeometryBlocks > 0, 'No geometry block was read');
    }
    const reopenedBytes = await readFile(savedFile);
    checks.fileUnchanged = sha256(reopenedBytes) === checks.file.sha256;
    assert.equal(checks.comparison.equal, true, checks.comparison.issues.join('; '));
    assert.equal(checks.fileUnchanged, true, 'Opening changed the project file');
    checks.exceptions = app.page.exceptions;
    checks.console = app.page.consoleMessages.slice(-80);
    checks.mainDiagnostics = await mainDiagnostics(app.main);
    report.ok = true;
  } finally {
    if (exampleMoved) await rename(hiddenTarget, hiddenExample).catch(() => {});
  }
} catch (error) {
  report.error = error.stack;
  try {
    checks.domAtError = await domState();
    checks.exceptions = app?.page?.exceptions;
    checks.console = app?.page?.consoleMessages?.slice(-80);
    checks.mainDiagnostics = await mainDiagnostics(app.main);
    checks.beforeAtError = await summarize();
  } catch {}
} finally {
  try { await closeApp({ graceful: false }); } catch {}
  try { await ui?.finish(); } catch {}
  ui?.kill();
  await saveReport();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

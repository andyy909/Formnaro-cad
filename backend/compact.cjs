'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const { installModel, matches } = require('./local-ai-download.cjs');
const labels = {
  freecad: [
    'FreeCAD',
    'FreeCAD',
    'FCStd, Helix, Entformungsschräge und Flächenwerkzeuge',
    'FCStd, helix, draft and surface tools',
  ],
  converter: [
    'STL-Konverter',
    'STL converter',
    'STL analysieren und in CAD umwandeln',
    'Analyse STL and convert it into CAD',
  ],
  'local-ai': [
    'Lokales KI-Labor',
    'Local AI lab',
    'CPU-Laufzeit und Training. Qwen und CAD-Module sind separate Downloads.',
    'CPU runtime and training. Qwen and CAD modules are separate downloads.',
  ],
};
const markers = { freecad: 'bin/freecadcmd.exe', converter: 'Formnaro-Konverter.exe', 'local-ai': 'python/python.exe' };
const { createHash } = require('node:crypto');
async function stat(file) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

// A damaged adapter index can be restored offline without replacing the CPU runtime.
async function restoreCatalog(folder, [bytes, sha256], signal) {
  const file = path.join(folder, 'modules.json');
  const previous = await stat(file);
  if (previous && !previous.isFile()) return;
  if (await matches(file, { bytes, sha256 }, signal)) return;
  const source = path.join(__dirname, '../packaging/ai-modules/modules.json');
  const data = await fs.readFile(source);
  if (data.length !== bytes || createHash('sha256').update(data).digest('hex') !== sha256) return;
  const scratch = await fs.mkdtemp(path.join(folder, '.catalog-'));
  try {
    const restored = path.join(scratch, 'modules.json');
    await fs.writeFile(restored, data, { flag: 'wx', signal });
    signal?.throwIfAborted();
    await fs.rename(restored, file);
  } finally {
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}

// Only package files belong to the catalogue. Never interpret a path supplied by the renderer.
async function inspect(root, id, catalog, signal, cache) {
  if (!Object.hasOwn(markers, id)) throw Error('Unknown package');
  const folder = path.join(root, id);
  const parent = await stat(folder);
  if (!parent) return 'missing';
  if (!parent.isDirectory()) throw Error('Ungültiger Paketordner / Invalid package folder');
  const files = catalog.packages[id].files;
  if (!files?.[markers[id]]?.[0]) throw Error('Ungültiger Paketkatalog / Invalid package catalog');
  if (id === 'local-ai' && files['modules.json'] && (await stat(path.join(folder, markers[id])))?.isFile()) {
    await restoreCatalog(folder, files['modules.json'], signal);
  }
  const entries = Object.entries(files);
  let next = 0,
    broken = false;
  async function check() {
    while (!broken && next < entries.length) {
      signal?.throwIfAborted();
      const [name, [bytes, sha256]] = entries[next++];
      const file = path.join(folder, name);
      const info = await stat(file);
      if (!info?.isFile() || info.size !== bytes) {
        broken = true;
        return;
      }
      const signature = [info.ino, info.mtimeMs, info.ctimeMs, sha256].join(':');
      if (cache?.get(file) === signature) continue;
      const ok =
        bytes < 1024 * 1024
          ? createHash('sha256')
              .update(await fs.readFile(file, { signal }))
              .digest('hex') === sha256
          : await matches(file, { bytes, sha256 }, signal);
      if (!ok) {
        broken = true;
        return;
      }
      cache?.set(file, signature);
    }
  }
  await Promise.all(Array.from({ length: 8 }, check));
  return broken ? 'damaged' : 'ready';
}
async function hasPackage(root, id, catalog, signal, cache) {
  return (await inspect(root, id, catalog, signal, cache)) === 'ready';
}

// Stage and validate everything before touching the installed folder.
// Keep the former tree outside the temporary directory so a failed rollback can never erase it.
async function publish(root, id, staged, rename = fs.rename) {
  const dest = path.join(root, id);
  const old = await stat(dest);
  if (!old) {
    await rename(staged, dest);
    return;
  }
  if (!old.isDirectory()) throw Error('Ungültiger Paketordner / Invalid package folder');
  const recovery = await fs.mkdtemp(path.join(root, '.recovery-' + id + '-'));
  const backup = path.join(recovery, id);
  try {
    await rename(dest, backup);
  } catch (error) {
    await fs.rmdir(recovery).catch(() => {});
    throw error;
  }
  try {
    await rename(staged, dest);
  } catch (error) {
    try {
      await rename(backup, dest);
    } catch {
      throw Error('Wiederherstellung erforderlich / Restore backup: ' + backup, { cause: error });
    }
    await fs.rmdir(recovery).catch(() => {});
    throw error;
  }
  return backup;
}

async function unpack(zip, dir, signal) {
  await exec(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', dir], {
    windowsHide: true,
    signal,
  });
}
class PackageDownloadError extends Error {}
async function install({ root, id, catalog, file, signal, progress = () => {}, extract = unpack, get = fetch, cache }) {
  if (await hasPackage(root, id, catalog, signal, cache)) return;
  const item = catalog.packages[id];
  const tmp = await fs.mkdtemp(path.join(root, '.install-'));
  try {
    const zip = path.join(tmp, item.name);
    if (file) {
      if ((await fs.stat(file)).size !== item.bytes) throw Error('Falsches Paket / Incorrect package: ' + item.name);
      await fs.copyFile(file, zip);
      if (!(await matches(zip, item, signal))) throw Error('Prüfsumme falsch / Checksum mismatch: ' + item.name);
    } else {
      const url = 'https://github.com/andyy909/Formnaro-cad/releases/download/' + catalog.tag + '/' + item.name;
      await installModel(tmp, {
        signal,
        list: [item],
        progress,
        get: (_, offset, s) =>
          get(url, { signal: AbortSignal.any([s, AbortSignal.timeout(1800000)]), redirect: 'follow' }),
      }).catch((cause) => {
        throw new PackageDownloadError(cause.message, { cause });
      });
    }
    signal.throwIfAborted();
    const target = path.join(tmp, id);
    await fs.mkdir(target);
    progress(item.bytes);
    await extract(zip, target, signal);
    signal.throwIfAborted();
    if (!(await hasPackage(tmp, id, catalog, signal))) throw Error('Unvollständiges Paket / Incomplete package');
    signal.throwIfAborted();
    return await publish(root, id, target);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
function mount(win, root, catalog, activate, { ipcMain, dialog } = require('electron')) {
  const controller = new AbortController();
  const cache = new Map();
  const sources = new Map();
  const check = (id) => inspect(root, id, catalog, controller.signal, cache);
  let busy = false;
  async function ensure(id, en) {
    const t = (de, english) => (en ? english : de);
    if (!Object.hasOwn(labels, id)) throw Error('Unknown package');
    if (busy) throw Error(t('Eine Installation läuft bereits.', 'Installation already in progress.'));
    const state = await check(id);
    if (state === 'ready') {
      activate(id);
      return true;
    }
    if (busy) throw Error(t('Eine Installation läuft bereits.', 'Installation already in progress.'));
    busy = true;
    try {
      const item = catalog.packages[id],
        label = labels[id];
      const repair = state === 'damaged';
      let local;
      if (repair) {
        for (const candidate of [
          sources.get(id),
          path.resolve(root, '..', '..', item.name),
          path.resolve(root, '..', item.name),
        ]) {
          if (candidate && (await matches(candidate, item, controller.signal).catch(() => false))) {
            local = candidate;
            break;
          }
        }
      }
      const signal = controller.signal;
      let file = local;
      let failure;
      for (;;) {
        signal.throwIfAborted();
        if (!repair || failure) {
          const answer = await dialog.showMessageBox(win, {
            type: failure ? 'warning' : 'question',
            title: 'Formnaro · ' + catalog.tag,
            message:
              (failure ? t('Reparatur · ', 'Repair · ') : '') +
              label[+en] +
              ' · ' +
              Math.round(item.bytes / 1e6) +
              ' MB',
            detail:
              (failure
                ? t(
                    'Automatischer GitHub-Download fehlgeschlagen. Das Paket blieb unverändert.',
                    'Automatic GitHub download failed. The package is unchanged.',
                  ) +
                  '\n' +
                  failure.message
                : label[2 + Number(en)]) +
              '\n\n' +
              item.name,
            buttons: [
              failure ? t('Erneut versuchen', 'Retry') : t('Von GitHub laden', 'Download from GitHub'),
              t('Lokales ZIP wählen', 'Choose local ZIP'),
              t('Abbrechen', 'Cancel'),
            ],
            defaultId: 1,
            cancelId: 2,
          });
          if (answer.response === 2) return false;
          if (answer.response === 1) {
            const selection = await dialog.showOpenDialog(win, {
              title: item.name,
              properties: ['openFile'],
              filters: [{ name: 'ZIP', extensions: ['zip'] }],
            });
            if (selection.canceled || !selection.filePaths[0]) return false;
            file = selection.filePaths[0];
          }
        }
        signal.throwIfAborted();
        win.setProgressBar(2);
        try {
          await install({
            root,
            id,
            catalog,
            cache,
            file,
            signal,
            progress: (n) => {
              if (!win.isDestroyed()) win.setProgressBar(n >= item.bytes ? 2 : n / item.bytes);
            },
          });
          break;
        } catch (error) {
          if (!repair || !(error instanceof PackageDownloadError) || signal.aborted || win.isDestroyed()) throw error;
          win.setProgressBar(-1);
          failure = error;
        }
      }
      if (file) sources.set(id, file);
      activate(id);
      return true;
    } finally {
      busy = false;
      if (!win.isDestroyed()) win.setProgressBar(-1);
    }
  }
  ipcMain.handle('cad-compact:ensure', async (event, { id, english } = {}) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
      return { ok: false, error: 'Invalid window' };
    const en = english === true;
    try {
      if (id === 'list') {
        const ids = Object.keys(labels);
        const installed = [];
        for (const key of ids) installed.push(await check(key));
        const buttons = ids.map(
          (key, i) =>
            labels[key][+en] +
            (installed[i] === 'ready'
              ? ' ✓'
              : installed[i] === 'damaged'
                ? en
                  ? ' · Repair'
                  : ' · Reparieren'
                : ' · ' + Math.round(catalog.packages[key].bytes / 1e6) + ' MB'),
        );
        buttons.push(en ? 'Close' : 'Schließen');
        const { response } = await dialog.showMessageBox(win, {
          title: 'Formnaro · ' + catalog.tag,
          message: en ? 'Optional packages' : 'Zusatzpakete',
          detail: en
            ? 'Choose a package to install. ✓ Installed'
            : 'Paket zur Installation auswählen. ✓ Bereits installiert',
          buttons,
          cancelId: 3,
          defaultId: 3,
        });
        if (!ids[response] || installed[response] === 'ready') return { ok: true, value: false };
        id = ids[response];
      }
      return { ok: true, value: await ensure(id, en) };
    } catch (e) {
      if (!win.isDestroyed())
        await dialog.showMessageBox(win, {
          type: 'error',
          title: 'Formnaro',
          message: en ? 'Package installation failed' : 'Installation des Zusatzpakets fehlgeschlagen',
          detail: e.message,
        });
      return { ok: false, error: e.message };
    }
  });
  win.once('closed', () => {
    controller.abort();
    ipcMain.removeHandler('cad-compact:ensure');
  });
}
module.exports = { mount, install, hasPackage, inspect, publish };

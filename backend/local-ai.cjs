const fs = require('node:fs');
const path = require('node:path');
const { files, total, matches, installModel } = require('./local-ai-download.cjs');
const { createResident } = require('./ai-resident.cjs');
function installLocalAI(
  win,
  root,
  base,
  { ipcMain, dialog, shell } = require('electron'),
  profile = path.join(path.dirname(base), 'KI-Training'),
) {
  // Use the immutable index in the app, never parse a mutable runtime copy at startup.
  const catalog = require('../packaging/ai-modules/modules.json');
  const { parent, stack, hashes } = catalog;
  const modules = path.join(path.dirname(base), 'Formnaro-14e', 'modules');
  const adapters = require('./optional-downloads.cjs').createModules(modules, catalog);
  const cuda = require('./local-ai-cuda.cjs').createCuda(root, path.join(path.dirname(base), 'CUDA'));
  const resident = createResident(
    path.join(root, 'python/python.exe'),
    path.join(root, 'worker'),
    profile,
    base,
    'auto',
    modules,
    cuda.location,
  );
  let task = null,
    ready = false,
    modelReady = false,
    modulesReady = false,
    checked = false,
    done = 0,
    file = '';
  let lab;
  async function checkModules(signal) {
    for (const [id, sha256] of Object.entries(hashes)) {
      const weight = path.join(modules, id, 'adapter_model.safetensors');
      if (!(await matches(weight, { bytes: (await fs.promises.stat(weight)).size, sha256 }, signal)))
        throw Error('Beschädigtes KI-Modul.');
    }
  }
  function training() {
    return (lab ??= require('./ai-training.cjs').createTraining(
      profile,
      root,
      path.join(root, 'lab', 'ai', 'training'),
      {
        python: path.join(root, 'python/python.exe'),
        base,
        modules,
        cudaRoot: cuda.location,
        stack,
        parent,
        ready: () => ready,
      },
    ));
  }
  const labState = () => lab?.api({ action: 'state' });
  const state = () => ({
    variants: ready
      ? training()
          .api({ action: 'state' })
          .records.filter((r) => !r.bundled && r.mode !== 'test')
          .map(({ id, name }) => ({ id, name }))
      : [],
    training: !!labState()?.current?.running,
    ready,
    modelReady,
    modulesReady,
    cuda: cuda.state(),
    total: task?.action === 'modules' ? adapters.total : task?.action === 'cuda' ? cuda.state().bytes : total,
    done,
    file,
    busy: task?.action,
    count: Object.keys(hashes).length,
    device: resident.state().gpu,
    loaded: resident.state().phase === 'ready',
  });
  async function run({ action, text, request, variant }) {
    if (action === 'training') {
      // Reading the initial lab status must work before optional models exist.
      // Creating the live training service would try to stat missing adapters.
      if (!ready && request?.action === 'examples') return require('./ai-training.cjs').readTrainingExamples(profile);
      if (!ready && request?.action === 'scan') return { skipped: 0, records: null };
      if (!ready && request?.action === 'release') await lab?.release();
      if (!ready && ['state', 'release'].includes(request?.action))
        return { portable: true, ready: false, records: [], current: null, resident: resident.state(), baseBytes: 0 };
      if (!ready) throw Error('Zuerst Qwen und die 16 CAD-Module unter Lokale KI einrichten.');
      const service = training();
      if (request?.action === 'folder') {
        const error = await shell.openPath(profile);
        if (error) throw Error(error);
        return true;
      }
      if (!['start', 'prepare', 'activate'].includes(request?.action)) return service.api(request);
      if (!ready || task) throw Error('Zuerst Qwen unter „Lokale KI“ laden und laufende Anfragen abschließen.');
      await resident.release();
      if (request.action === 'start' && request.mode !== 'ask') await checkModules();
      if (task || !ready || win.isDestroyed()) throw Error('Die lokale KI ist beschäftigt.');
      return service.api(request);
    }
    if (action === 'state') return state();
    if (action === 'cancel') {
      task?.abort();
      if (task?.action === 'ask') await resident.release();
      return state();
    }
    if (labState()?.current?.running && action !== 'check')
      throw Error('Bitte zuerst den Lauf im Trainingslabor beenden.');
    if (task) throw Error('Lokale KI ist beschäftigt.');
    const current = new AbortController();
    task = current;
    current.action = action;
    const { signal } = current;
    try {
      if (action === 'release') await resident.release();
      else if (action === 'check') {
        await cuda.check(signal);
        if (!checked) {
          let valid = true;
          for (const f of files)
            if (!(await matches(path.join(base, f.name), f, signal))) {
              valid = false;
              break;
            }
          modelReady = valid;
          modulesReady = await adapters.check(signal);
          ready = modelReady && modulesReady;
          checked = true;
        }
      } else if (action === 'modules' && !modulesReady) {
        done = 0;
        file = 'CAD';
        try {
          await adapters.install(signal, (n, label) => {
            done = n;
            file = label;
          });
        } catch (e) {
          throw Error('CAD-Module konnten nicht geladen werden. Erneut versuchen. ' + (e.cause?.code || e.message));
        }
        modulesReady = true;
        ready = modelReady;
      } else if (action === 'cuda') {
        done = 0;
        file = 'CUDA';
        await resident.release();
        await lab?.release();
        await cuda.install(signal, (n, label) => {
          done = n;
          file = label;
        });
      } else if (action === 'install' || action === 'import') {
        let source;
        if (action === 'import') {
          const choice = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'Qwen3-0.6B' });
          if (choice.canceled) return;
          source = choice.filePaths[0];
        }
        await resident.release();
        ready = modelReady = false;
        done = 0;
        await installModel(base, {
          signal,
          source,
          progress: (n, name) => {
            done = n;
            file = name;
          },
        });
        checked = modelReady = true;
        ready = modulesReady;
      } else if (action === 'ask' && ready && typeof text === 'string' && text.trim() && text.length <= 600) {
        if (resident.state().phase !== 'ready') {
          await checkModules(signal);
        }
        signal.throwIfAborted();
        await lab?.release();
        signal.throwIfAborted();
        const personal = variant ? training().variant(variant) : null;
        const selected = personal ? { core: personal.core, active: { ...stack.active, ...personal.active } } : stack;
        const result = await resident.request({
          parent: variant || parent,
          stack: selected,
          mode: 'ask',
          text: text.trim(),
        });
        return { ...result, device: resident.state().gpu };
      } else throw Error('Modell oder Eingabe fehlt.');
    } catch (error) {
      if (action === 'check') ready = false;
      if (signal.aborted) throw Error('Abgebrochen.');
      if (action === 'install' || action === 'import')
        throw Error(
          (action === 'install'
            ? file + ' · Download fehlgeschlagen. Erneut versuchen oder Modellordner wählen. '
            : 'Modellordner prüfen. ') + (error.code || error.cause?.code || error.message),
        );
      throw error;
    } finally {
      task = null;
    }
  }
  ipcMain.handle('cad-ai:local', async (event, arg) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
      return { ok: false, error: 'Fenster ungültig.' };
    try {
      return { ok: true, value: await run(arg) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  win.once('closed', () => {
    task?.abort();
    lab?.stop();
    void lab?.release();
    void resident.release();
    ipcMain.removeHandler('cad-ai:local');
  });
}
module.exports = { installLocalAI };

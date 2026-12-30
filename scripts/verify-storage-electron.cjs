// No BrowserWindow. Exercise Electron's real utilityProcess instead of the
// worker_threads fallback used by the deterministic interruption test.
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createProgramStore } = require('../backend/program-storage.cjs');
const { createFnpackStore } = require('../backend/fnpack-store.cjs');
const { runStorageWorker } = require('../backend/run-storage-worker.cjs');
const directory = process.env.FORMNARO_STORAGE_FIXTURE;
assert(directory && fs.readdirSync(directory).length === 0);
app.setPath('userData', directory);
app.disableHardwareAcceleration();
const project = (name) => ({ format: 'OfflineCAD', version: 44, nodes: [], name });
async function check() {
  const data = path.join(directory, 'Daten');
  const appData = createProgramStore(data);
  const key = 'offlinecad-autosave-v7';
  appData.initialize();
  const file = path.join(data, 'Paket-Autosicherung.fnpack');
  const stores = [0, 1].map(() => createFnpackStore({ recoveryFile: file }));
  try {
    await stores[0].saveRecovery({ project: project('start'), blocks: [] });
    await appData.changeRecovery({ key, value: JSON.stringify(project('start')), revision: 'missing' });
    for (let i = 1; i <= 3; i++) {
      const values = ['A' + i, 'B' + i];
      const revision = appData.read(key).revision;
      const previous = [fs.readFileSync(path.join(data, 'autosicherung-cad-v7.json')), fs.readFileSync(file)];
      await Promise.all(stores.map((s) => s.openRecovery()));
      for (const type of ['ocad', 'fnpack']) {
        const jobs = values.map((name, n) =>
          type === 'ocad'
            ? runStorageWorker({
                kind: 'ocad',
                directory: data,
                args: { key, revision, value: JSON.stringify(project(name)) },
              })
            : stores[n].saveRecovery({ project: project(name), blocks: [] }),
        );
        const results = await Promise.allSettled(jobs);
        assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, JSON.stringify(results));
        const failed = results.find((r) => r.status === 'rejected').reason;
        assert.match(failed.message, /geändert|bereits/);
        const winner = values[results.findIndex((r) => r.status === 'fulfilled')];
        if (type === 'ocad') {
          assert.equal(JSON.parse(appData.read(key).value).name, winner);
          assert.deepEqual(fs.readFileSync(path.join(data, 'autosicherung-cad-v7.json.vorher')), previous[0]);
        } else {
          assert.equal((await stores[0].openRecovery()).project.name, winner);
          assert.deepEqual(fs.readFileSync(file + '.vorher'), previous[1]);
        }
      }
    }
    fs.writeFileSync(path.join(directory, 'verified'), '6');
  } finally {
    await Promise.all(stores.map((s) => s.close()));
  }
}
app
  .whenReady()
  .then(check)
  .then(
    () => app.exit(0),
    (e) => {
      console.error(e);
      app.exit(1);
    },
  );

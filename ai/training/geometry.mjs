import { parentPort, workerData, Worker } from 'node:worker_threads';
import { availableParallelism, freemem } from 'node:os';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Each worker owns a native kernel. No CAD handles are shared between threads.
const files = ['after.json', 'extra-after.json']
  .map((name) => join(workerData, name))
  .filter((file) => existsSync(file))
  .map((file) => ({ file, rows: JSON.parse(readFileSync(file, 'utf8')) }));
const queue = files.flatMap((f) => f.rows).filter((row) => row.command);
const total = queue.length;
const heavy = (op) => ['thread', 'tap', 'pilot'].includes(op);
const parallel = queue.filter((row) => heavy(row.command.op)).length >= 4;
const count = parallel
  ? Math.max(1, Math.min(4, Math.floor(availableParallelism() / 3), Math.floor(freemem() / 1.5e9)))
  : 1;
let done = 0,
  next = 0;
function launch() {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./geometry-check.mjs', import.meta.url));
    let row;
    const dispatch = () => {
      row = queue[next++];
      if (!row) {
        w.postMessage(null);
        return;
      }
      if (done % 8 === 0 || heavy(row.command.op))
        parentPort.postMessage({ progress: { done, total, latest: row.text } });
      w.postMessage(row.command);
    };
    w.on('message', (g) => {
      if (!row || typeof g?.valid !== 'boolean') {
        reject(new Error('Unvollständige Geometrieprüfung.'));
        w.terminate();
        return;
      }
      row.geometry = g;
      done++;
      dispatch();
    });
    w.on('error', reject);
    w.on('exit', (code) => {
      if (code || row) reject(new Error('Geometrieprüfung abgebrochen.'));
      else resolve();
    });
    dispatch();
  });
}
if (total) await Promise.all(Array.from({ length: count }, launch));
if (done !== total) throw Error('CAD-Prüfung unvollständig.');
const stats = files.map(({ file, rows }) => {
  writeFileSync(file, JSON.stringify(rows));
  return {
    tested: rows.filter((r) => r.command).length,
    matched: rows.filter((r) => r.geometry?.valid && r.ok).length,
  };
});
parentPort.postMessage({ ...stats[0], ...(stats[1] ? { extra: stats[1] } : {}) });

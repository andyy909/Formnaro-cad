// Loaded only by the test's subprocess and its storage worker thread.
const fs = require('node:fs');
const path = require('node:path');
const { isMainThread } = require('node:worker_threads');
if (!isMainThread && process.env.FORMNARO_FAULT_TEST) {
  const { directory, target, fault } = JSON.parse(process.env.FORMNARO_FAULT_TEST);
  const own = (p) => path.dirname(p) === directory && /^\.formnaro-.*\.tmp$/.test(path.basename(p));
  const noSpace = () => Object.assign(Error('ENOSPC simulated'), { code: 'ENOSPC' });
  const write = fs.writeFileSync,
    open = fs.promises.open;
  if (fault === 'full') {
    const files = new Set(),
      openSync = fs.openSync;
    fs.openSync = function (p, ...args) {
      const fd = openSync(p, ...args);
      if (typeof p === 'string' && own(p)) files.add(fd);
      return fd;
    };
    fs.writeFileSync = function (p, data, ...args) {
      if (!files.has(p)) return write(p, data, ...args);
      write(p, Buffer.from(data).subarray(0, 7));
      write(path.join(directory, 'partial'), '7');
      throw noSpace();
    };
    fs.promises.open = async function (p, ...args) {
      const h = await open(p, ...args);
      if (own(p))
        h.writeFile = async (data) => {
          await h.write(Buffer.from(data).subarray(0, 7));
          write(path.join(directory, 'partial'), '7');
          throw noSpace();
        };
      return h;
    };
  }
  if (fault === 'pause') {
    // The writer has already validated the predecessor and synced the temp file.
    const wait = () => {
      write(path.join(directory, 'paused'), 'ready');
      const until = Date.now() + 30000,
        lock = new Int32Array(new SharedArrayBuffer(4));
      while (!fs.existsSync(path.join(directory, 'resume'))) {
        if (Date.now() > until) throw Error('Storage test barrier timeout');
        Atomics.wait(lock, 0, 0, 15);
      }
    };
    const sync = fs.renameSync,
      asyncRename = fs.promises.rename;
    fs.renameSync = (a, b) => {
      if (b === target) wait();
      return sync(a, b);
    };
    fs.promises.rename = (a, b) => {
      if (b === target) wait();
      return asyncRename(a, b);
    };
  }
}

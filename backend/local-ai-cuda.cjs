'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const { installModel } = require('./local-ai-download.cjs');
const wheel = {
  name: 'torch-2.14.1+cu130-cp312-cp312-win_amd64.whl',
  bytes: 1990608063,
  sha256: '0a09031e93632d14ef49553acd6211ece3ae9cdc0969a369b8c24e3cc4d15be9',
};
function download(name, offset, signal) {
  return fetch('https://download-r2.pytorch.org/whl/cu130/' + encodeURIComponent(wheel.name), {
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(3600000)]),
    headers: { 'accept-encoding': 'identity', ...(offset ? { Range: 'bytes=' + offset + '-' } : {}) },
  });
}
function createCuda(root, dir) {
  const target = path.join(dir, wheel.name.slice(0, -4));
  const file = path.join(dir, wheel.name);
  const worker = async (signal, ...args) =>
    (
      await exec(path.join(root, 'python/python.exe'), ['-I', '-B', path.join(root, 'worker/cuda_setup.py'), ...args], {
        windowsHide: true,
        signal,
        timeout: args.length ? 600000 : 10000,
      })
    ).stdout.trim();
  let name = '',
    installed = false;
  async function check(signal) {
    name = await worker(signal).catch(() => '');
    installed = !!name && (await fs.readFile(path.join(target, 'ready'), 'utf8').catch(() => '')) === wheel.sha256;
  }
  async function install(signal, progress) {
    if (!name || installed) throw Error('CUDA ist bereits eingerichtet oder keine passende GPU erkannt.');
    signal.throwIfAborted();
    await fs.mkdir(dir, { recursive: true });
    const space = await fs.statfs(dir);
    const partial = await fs.stat(file).catch(() => fs.stat(file + '.part').catch(() => null));
    if (space.bavail * space.bsize < 9e9 - Math.min(wheel.bytes, partial?.size || 0))
      throw Error('Für CUDA werden bis zu 9 GB freier Speicher benötigt.');
    await installModel(dir, {
      signal,
      get: download,
      list: [wheel],
      progress: (n) => progress(n, n === wheel.bytes ? 'CUDA · Prüfung / Setup' : 'PyTorch CUDA 13.0'),
    });
    const stage = await fs.mkdtemp(path.join(dir, 'setup-'));
    try {
      try {
        await worker(signal, file, stage);
      } catch (error) {
        signal.throwIfAborted();
        throw Error(
          'CUDA-Test fehlgeschlagen. Grafikspeicher und freien Speicherplatz prüfen. Qwen bleibt auf der CPU.',
          { cause: error },
        );
      }
      signal.throwIfAborted();
      await fs.writeFile(path.join(stage, 'ready'), wheel.sha256);
      await fs.rename(stage, target);
      installed = true;
      await fs.unlink(file).catch(() => {});
    } finally {
      if (!installed) await fs.rm(stage, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  return {
    check,
    install,
    state: () => ({ name, installed, bytes: wheel.bytes }),
    location: () => (installed ? target : ''),
  };
}
module.exports = { createCuda };

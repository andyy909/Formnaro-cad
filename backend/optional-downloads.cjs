'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { installModel, matches } = require('./local-ai-download.cjs');
const server = 'https://formnaro.de/downloads/';

async function download(relative, offset, signal) {
  return fetch(new URL(relative, server), {
    redirect: 'error',
    headers: { 'accept-encoding': 'identity', ...(offset ? { Range: 'bytes=' + offset + '-' } : {}) },
    signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(1800000)]),
  });
}
async function exampleFile(entry, directory, signal) {
  const { file: name, bytes, sha256 } = entry;
  const folder = path.join(directory, sha256);
  const file = path.join(folder, name);
  try {
    await installModel(folder, {
      list: [{ name, bytes, sha256 }],
      signal,
      get: (_, offset, s) => download('beispiele/' + sha256 + '/' + name, offset, s),
    });
    return file;
  } catch (error) {
    if (signal?.aborted) throw error;
    throw Error(
      'Beispiel ' +
        name +
        ' konnte nicht geladen werden. Internetverbindung und Speicherplatz prüfen und erneut anklicken.',
      { cause: error },
    );
  }
}
function createModules(folder, manifest) {
  const files = Object.entries(manifest.files).map(([key, f]) => {
    const [id, name] = key.split('/');
    if (!Object.hasOwn(manifest.hashes, id) || !/^[a-f0-9-]{36}\/adapter_(model\.safetensors|config\.json)$/.test(key))
      throw Error('Ungültiger Modulkatalog.');
    return { ...f, id, name, key };
  });
  async function check(signal) {
    for (const f of files) if (!(await matches(path.join(folder, f.id, f.name), f, signal))) return false;
    return true;
  }
  async function install(signal, progress) {
    let done = 0;
    for (const [i, f] of files.entries()) {
      await installModel(path.join(folder, f.id), {
        list: [f],
        signal,
        get: (_, offset, s) => download('qwen/14e/' + f.key, offset, s),
        progress: (n) => progress(done + n, 'CAD · ' + (Math.floor(i / 2) + 1) + '/16'),
      });
      done += f.bytes;
    }
  }
  return { check, install, total: files.reduce((n, f) => n + f.bytes, 0) };
}
module.exports = { exampleFile, createModules };

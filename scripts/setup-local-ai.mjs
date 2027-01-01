import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const zipHash = '4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3';
const zipName = 'python-3.12.10-embed-amd64.zip';

export function pythonArchive() {
  const zip = path.resolve('work', zipName);
  fs.mkdirSync(path.dirname(zip), { recursive: true });
  if (!fs.existsSync(zip)) {
    const tmp = zip + '.' + process.pid + '.part';
    try {
      execFileSync(
        'curl.exe',
        [
          '--proto',
          '=https',
          '--fail',
          '--silent',
          '--show-error',
          '--retry',
          '3',
          '-o',
          tmp,
          'https://www.python.org/ftp/python/3.12.10/' + zipName,
        ],
        { stdio: 'inherit' },
      );
      assert.equal(sha(tmp), zipHash, zipName);
      fs.renameSync(tmp, zip);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  assert.equal(sha(zip), zipHash, zipName);
  return zip;
}

export function verifyModules(root = 'packaging/ai-modules', file = path.join(root, 'modules.json')) {
  const { parent, stack, hashes, files } = JSON.parse(fs.readFileSync(file));
  const ids = new Set([stack.core, ...Object.values(stack.active)]);
  assert.equal(ids.size, 16);
  assert(ids.has(parent));
  assert.deepEqual(new Set(Object.keys(hashes)), ids);
  for (const id of ids) {
    assert.match(id, /^[a-f0-9-]{36}$/);
    for (const name of ['adapter_model.safetensors', 'adapter_config.json']) {
      const entry = files[id + '/' + name];
      assert(Number.isSafeInteger(entry.bytes) && entry.bytes > 0);
      assert.match(entry.sha256, /^[a-f0-9]{64}$/);
    }
    assert.equal(files[id + '/adapter_model.safetensors'].sha256, hashes[id], id);
  }
  assert.equal(Object.keys(files).length, 32);
  return ids;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(verifyModules().size, 'Formnaro adapter pins verified', pythonArchive());
}

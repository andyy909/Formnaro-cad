const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const files = require('./local-ai-files.json');
const revision = 'c1899de289a04d12100db370d81485cdf75e47ca';
const total = files.reduce((sum, f) => sum + f.bytes, 0);
async function matches(file, f, signal) {
  if ((await fs.promises.stat(file).catch(() => null))?.size !== f.bytes) return false;
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest('hex') === f.sha256;
}
async function remote(name, start, signal) {
  // Accept files from main only if their bytes match the pinned revision.
  for (let attempt = 0; attempt < 6; attempt++) {
    if (attempt > 1) await require('node:timers/promises').setTimeout(300 * attempt, undefined, { signal });
    const ref = attempt % 2 ? 'main' : revision;
    try {
      const r = await resolveFile(name, start, signal, ref);
      if (r.ok || attempt === 5) return r;
      await r.body?.cancel();
    } catch (error) {
      if (signal?.aborted || attempt === 5 || !(error instanceof TypeError)) throw error;
    }
  }
}
async function resolveFile(name, start, signal, ref) {
  let url = new URL('https://huggingface.co/Qwen/Qwen3-0.6B/resolve/' + ref + '/' + name);
  for (let i = 0; i < 6; i++) {
    if (
      url.protocol !== 'https:' ||
      !/(^|\.)(huggingface\.co|hf\.co)$/.test(url.hostname) ||
      url.username ||
      url.password
    )
      throw Error('Ungültige Weiterleitung.');
    const response = await fetch(url, {
      signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(3600000)]),
      redirect: 'manual',
      headers: {
        'accept-encoding': 'identity',
        'user-agent': 'Formnaro/0.173',
        ...(start ? { Range: 'bytes=' + start + '-' } : {}),
      },
    });
    if (response.status < 300 || response.status >= 400) return response;
    await response.body?.cancel();
    url = new URL(response.headers.get('location'), url);
  }
  throw Error('Zu viele Weiterleitungen.');
}
async function installModel(dir, { source, signal, progress = () => {}, get = remote, list = files } = {}) {
  await fs.promises.mkdir(dir, { recursive: true });
  let done = 0;
  for (const f of list) {
    signal?.throwIfAborted();
    const file = path.join(dir, f.name),
      part = file + '.part';
    progress(done, f.name);
    if (!(await matches(file, f, signal))) {
      let offset = (await fs.promises.stat(part).catch(() => null))?.size || 0;
      if (source || offset >= f.bytes) offset = 0;
      let input;
      if (source) input = fs.createReadStream(path.join(source, f.name));
      else {
        const r = await get(f.name, offset, signal);
        if (r.status === 200) offset = 0;
        else if (
          r.status !== 206 ||
          r.headers.get('content-range') !== 'bytes ' + offset + '-' + (f.bytes - 1) + '/' + f.bytes
        ) {
          await r.body?.cancel();
          throw Error('Download ' + f.name + ' (HTTP ' + r.status + ').');
        }
        input = r.body;
      }
      let n = offset;
      await pipeline(
        input,
        async function* (chunks) {
          for await (const chunk of chunks) {
            n += chunk.length;
            if (n > f.bytes) throw Error('Datei zu groß: ' + f.name);
            progress(done + n, f.name);
            yield chunk;
          }
        },
        fs.createWriteStream(part, { flags: offset ? 'a' : 'w' }),
        { signal },
      );
      if (!(await matches(part, f, signal))) {
        await fs.promises.unlink(part);
        throw Error('Prüfsumme oder Größe falsch: ' + f.name);
      }
      signal?.throwIfAborted();
      await fs.promises.rename(part, file);
    }
    done += f.bytes;
  }
  progress(done, '');
}
module.exports = { installModel, matches, files, total, revision };

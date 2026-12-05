// Fetch the pinned STL converter runtime from the official portable release.
// The converter is a Windows PyInstaller build and is not stored in Git; the
// official release archive is hash-verified against its published SHA256SUMS.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {Readable, Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';

const RELEASE_URL = process.env.FORMNARO_CONVERTER_RELEASE_URL
  ?? 'https://github.com/andyy909/Formnaro-cad/releases/download/v0.157.0-r2/Formnaro-v0.157.0-r2-Windows.zip';
const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const force = args.includes('--force');
const explicitArchive = option('--archive') ?? process.env.FORMNARO_CONVERTER_ARCHIVE;
const root = process.cwd();
const provenance = JSON.parse(fs.readFileSync(path.join(root, 'converter/provenance.json'), 'utf8'));
const target = path.join(root, 'converter', provenance.runtimeDirectory);
const exe = path.join(target, 'Formnaro-Konverter.exe');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function done(cached) {
  console.log(JSON.stringify({ok: true, cached, target, sha256: hash(exe), bytes: fs.statSync(exe).size}));
  process.exit(0);
}

if (!force && fs.existsSync(exe) && hash(exe) === provenance.headlessExeSha256) done(true);

const archive = explicitArchive
  ? path.resolve(explicitArchive)
  : path.join(root, 'work', 'downloads', path.basename(new URL(RELEASE_URL).pathname));
if (explicitArchive && !fs.existsSync(archive)) throw Error('Converter archive not found: ' + archive);

async function download(url, file) {
  const response = await fetch(url, {redirect: 'follow'});
  if (!response.ok || !response.body) throw Error(`Download failed (${response.status}): ${url}`);
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const temporary = file + '.part';
  let received = 0, nextReport = 128 * 1024 * 1024;
  const progress = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (received >= nextReport) { console.log(`  ${Math.round(received / 1048576)} MiB downloaded`); nextReport += 128 * 1024 * 1024; }
      callback(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body), progress, fs.createWriteStream(temporary));
  fs.renameSync(temporary, file);
}

if (!fs.existsSync(archive)) {
  console.log('Downloading converter release archive: ' + RELEASE_URL);
  await download(RELEASE_URL, archive);
}

const sumsUrl = new URL('SHA256SUMS.txt', RELEASE_URL).href;
const sums = await (await fetch(sumsUrl, {redirect: 'follow'})).text();
const archiveName = path.basename(new URL(RELEASE_URL).pathname);
const line = sums.split(/\r?\n/).find(row => {
  const fields = row.trim().split(/\s+/);
  return fields.length === 2 && fields[1].replace(/^\*/, '') === archiveName;
});
if (!line) throw Error('No published SHA256 for ' + archiveName);
const expectedArchive = line.split(/\s+/)[0].toLowerCase();
const actualArchive = hash(archive);
if (actualArchive !== expectedArchive) {
  fs.rmSync(archive, {force: true});
  throw Error(`Release archive checksum mismatch: expected ${expectedArchive}, got ${actualArchive}`);
}

function sevenZip() {
  const candidates = ['7z', '7za'];
  if (process.platform === 'win32') for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
    if (base) candidates.push(path.join(base, '7-Zip', '7z.exe'));
  }
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['i'], {stdio: 'ignore', windowsHide: true});
    if (probe.status === 0) return candidate;
  }
  throw Error('7-Zip is required to extract the converter runtime.');
}

const temporary = path.join(root, 'work', 'converter-extract');
fs.rmSync(temporary, {recursive: true, force: true});
fs.mkdirSync(temporary, {recursive: true});
const result = spawnSync(sevenZip(), ['x', '-y', '-o' + temporary, archive, 'Programmdateien/resources/converter/*'], {stdio: 'inherit', windowsHide: true});
if (result.status !== 0) throw Error('Converter extraction failed.');
const extracted = path.join(temporary, 'Programmdateien', 'resources', 'converter');
if (!fs.existsSync(path.join(extracted, 'Formnaro-Konverter.exe')) || !fs.existsSync(path.join(extracted, '_internal'))) {
  throw Error('Extracted converter runtime is incomplete.');
}
fs.rmSync(target, {recursive: true, force: true});
try {
  fs.renameSync(extracted, target);
} catch {
  fs.cpSync(extracted, target, {recursive: true});
}
fs.rmSync(temporary, {recursive: true, force: true});

if (hash(exe) !== provenance.headlessExeSha256) throw Error('Converter checksum does not match converter/provenance.json.');
done(false);

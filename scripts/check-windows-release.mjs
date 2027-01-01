import './verify-examples.mjs';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FORMNARO_VERSION, FORMNARO_BUILD_LABEL } from '../src/version.js';

const read = (file) => readFileSync(file, 'utf8');
const [pages, assets] = process.argv.slice(2);
const version = JSON.parse(read('package.json')).version;
assert.equal(FORMNARO_VERSION, version);
assert.equal(JSON.parse(read('package-lock.json')).packages[''].version, version);
const revision = FORMNARO_BUILD_LABEL.split(' ')[0];
assert.match(revision, /^r\d+$/);
const tag = 'v' + version + '-' + revision;
const base = 'https://github.com/andyy909/Formnaro-cad/releases/';
const download = base + 'download/' + tag + '/';
const archive = 'Formnaro-' + tag + '-Windows.zip';
const compact = 'Formnaro-' + tag + '-Kompakt-Windows.zip';
const optional = ['converter', 'freecad', 'local-ai'].map((id) => 'Formnaro-' + tag + '-' + id + '.zip');
const required = [archive, compact, ...optional, 'compact.json', 'SHA256SUMS.txt', 'Formnaro-Quellcode-' + tag + '.zip', 'Formnaro-CAD-Quellen.zip', 'Formnaro-FreeCAD-Quellen-1.1.4.zip'];

for (const file of ['README.md', 'README.de.md', 'docs/AKTUELLER-STAND.md']) {
  const text = read(file);
  for (const asset of required) assert.ok(text.includes(download + asset), file + ' lacks ' + asset);
  assert.ok(text.includes(base + 'tag/' + tag), file + ' lacks release notes');
  const first = text.match(/https:\/\/github\.com\/andyy909\/Formnaro-cad\/releases\/download\/[^\s"()]+-Windows\.zip/);
  assert.equal(first?.[0], download + archive, file);
}

const { examples } = JSON.parse(read('packaging/examples/manifest.json'));
const models = 'https://raw.githubusercontent.com/andyy909/Formnaro-cad/' + tag + '/packaging/examples/';
const expected = examples.map(({ id, file, sha256 }) =>
  id === 'robot' ? 'https://formnaro.de/downloads/beispiele/' + sha256 + '/' + file : models + file,
).sort();
for (const file of ['README.md', 'README.de.md', 'beispiele/README.md']) {
  const text = read(file);
  const links = [...text.matchAll(/\]\((https:\/\/(?:raw\.githubusercontent\.com|formnaro\.de)\/[^)]+\.fnpack)\)/g)];
  assert.deepEqual(links.map((match) => match[1]).sort(), expected, file + ' example downloads');
  if (file.startsWith('README')) {
    const windows = text.split(/\r?\n/).find((line) => line.startsWith('|') && line.includes(download + archive));
    const count = windows?.match(/(\d+) (?:Beispielprojekte|example projects)\b/)?.[1];
    assert.equal(Number(count), examples.length, file + ' Windows example count');
  }
}

if (pages) {
  let total = 0;
  for (const name of readdirSync(pages, { recursive: true }).filter((f) => f.endsWith('.html'))) {
    const html = read(join(pages, name)).split('<section aria-labelledby="history">')[0];
    for (const link of html.matchAll(/href="([^"]+-Windows\.zip)"[^>]*data-download-event="download-windows"/g)) {
      assert.equal(link[1], download + archive, name);
      total++;
    }
  }
  for (const file of ['index.html', 'en/index.html', 'entwicklung/index.html', 'en/development/index.html']) {
    const html = read(join(pages, file));
    assert.ok(html.includes(download + compact), file + ' lacks the compact edition');
    assert.ok(html.includes(download + archive) && html.includes(base + 'tag/' + tag), file);
  }
  console.log(total, 'Windows download buttons checked');
}
if (assets) {
  const catalog = JSON.parse(read(join(assets, 'compact.json')));
  assert.equal(catalog.tag, tag, 'Wrong compact package catalog');
  assert.deepEqual(Object.values(catalog.packages).map((entry) => entry.name).sort(), optional.sort());
  for (const file of required) assert.ok(statSync(join(assets, file)).size > 0, file);
}
console.log('Verified Windows release', tag);

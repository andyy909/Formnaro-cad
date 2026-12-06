import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { availableParallelism, totalmem } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [bundle, reportDir, scratch, mode] = process.argv.slice(2);
assert(bundle && reportDir && scratch && ['auto', 'guided'].includes(mode));
const appBundle = path.join(bundle, 'Formnaro.app');
const executable = path.join(appBundle, 'Contents', 'MacOS', 'Formnaro');
const resources = path.join(appBundle, 'Contents', 'Resources');
const started = new Date();
const rows = [];
const sessions = new Set();
const fileStat = process.versions.electron ? createRequire(import.meta.url)('original-fs').promises.stat : stat;
const STEP_HEADER = /^ISO-10303-21;/;
let canceled = false;
let app, gearbox, shaft;
let index = 0;
const plainEnv = { ...process.env };
for (const name of Object.keys(plainEnv)) {
  if (/^(ELECTRON_|NODE_|FORMNARO_|DYLD_)/.test(name)) delete plainEnv[name];
}

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const escape = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const clean = value => String(value)
  .replaceAll(scratch, '[Testordner]').replaceAll(reportDir, '[Berichtordner]')
  .replaceAll(process.env.HOME || '/unbekannt', '[Benutzerordner]')
  .replace(/ws:\/\/127\.0\.0\.1:[^\s'"]+/g, '[lokaler Testanschluss]');

function command(program, args, timeout = 10000) {
  return execFileSync(program, args, { env: plainEnv, timeout, encoding: 'utf8', stdio: ['ignore','pipe','pipe'], maxBuffer: 8*1024*1024 }).trim();
}
function optional(program, args) {
  try { return command(program, args); } catch { return 'unbekannt'; }
}
const machine = {
  macOS: optional('/usr/bin/sw_vers', ['-productVersion']),
  macOSBuild: optional('/usr/bin/sw_vers', ['-buildVersion']),
  chip: optional('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string']),
  arch: process.arch, kerne: availableParallelism(), speicherGiB: Math.round(totalmem()/1024**3),
};

async function saveReport() {
  const overview = {};
  for (const row of rows) overview[row.status] = (overview[row.status] || 0) + 1;
  const report = { build: '0.157.1-r3 arm64', started, mode, machine, overview, rows };
  await writeFile(path.join(reportDir, 'Ergebnisse.json'), JSON.stringify(report, null, 2));
  const table = rows.map(r => `<tr><th scope="row">${escape(r.name)}</th><td>${escape(r.kind)}</td>
    <td class="${escape(r.status)}">${escape(r.status)}</td><td>${r.seconds}s</td>
    <td><pre>${escape(typeof r.detail === 'string' ? r.detail : JSON.stringify(r.detail, null, 2))}</pre></td></tr>`).join('');
  await writeFile(path.join(reportDir, 'Bericht.html'), `<!doctype html><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1"><title>Formnaro Mac-Testbericht</title>
  <style>body{font:16px/1.5 system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem;color:#17233a;background:#f7fafc}
  table{background:white;border-collapse:collapse;width:100%}td,th{padding:.6rem;text-align:left;vertical-align:top;border-bottom:1px solid #d5dde5}
  th{width:24%} pre{font:13px/1.4 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere;margin:0}
  .Bestanden{color:#15583a;font-weight:700}.Fehler{color:#9e241e;font-weight:700}.Offen{color:#725008}.Übersprungen{color:#555}</style>
  <h1>Formnaro Mac-Testbericht</h1><p>Build ${escape(report.build)} · ${escape(started.toISOString())}</p>
  <p>${escape(Object.entries(overview).map(([k,v])=>v+' '+k).join(' · ') || 'Test gestartet')}</p>
  <p>${escape(machine.chip)} · macOS ${escape(machine.macOS)} (${escape(machine.macOSBuild)}) · ${machine.speicherGiB} GiB RAM</p>
  <p>Automatische Funktionsprüfungen verwenden synthetische Projekte. Geführte Antworten und Sichtprüfungen stehen separat in der Tabelle.</p>
  <table><thead><tr><th>Prüfung</th><th>Methode</th><th>Ergebnis</th><th>Zeit</th><th>Details</th></tr></thead><tbody>${table}</tbody></table>`);
}

async function check(name, run, kind = 'Automatisch') {
  if (canceled) return undefined;
  const begin = Date.now();
  console.log(name);
  let result;
  const entry = { name, kind, status: 'Bestanden', seconds: 0 };
  try { result = await run(); entry.detail = result ?? 'Geprüft'; }
  catch (error) { entry.status = error.open ? 'Offen' : 'Fehler'; entry.detail = clean(error.message); }
  entry.seconds = Math.round((Date.now() - begin)/100)/10;
  rows.push(entry);
  await saveReport();
  return result;
}
const unavailable = message => Object.assign(Error(message), { open: true });
function skip(name, detail) { rows.push({ name, kind: 'Geführt', status: 'Übersprungen', seconds: 0, detail }); }

async function until(probe, maxMs, reason) {
  const end = Date.now() + maxMs;
  while (!canceled && Date.now() < end) {
    const value = await probe();
    if (value) return value;
    await sleep(250);
  }
  throw Error(canceled ? 'Test abgebrochen.' : 'Zeitlimit für ' + reason);
}

async function connect(url) {
  assert.match(url, /^ws:\/\/127\.0\.0\.1:\d+\//);
  const ws = new WebSocket(url);
  const pending = new Map();
  let next = 0;
  let closed = false;
  const exceptions = [];
  ws.addEventListener('message', event => {
    const msg = JSON.parse(event.data);
    if (msg.method === 'Runtime.exceptionThrown')
      exceptions.push(clean(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text));
    pending.get(msg.id)?.(msg);
  });
  ws.addEventListener('close', () => {
    closed = true;
    for (const cb of pending.values()) cb({error: {message:'Testfenster wurde geschlossen.'}});
  });
  await until(() => ws.readyState === WebSocket.OPEN, 10000, 'lokale Testverbindung');
  function send(method, params = {}, maxMs = 30000) {
    const id = ++next;
    return new Promise((resolve, reject) => {
      if (closed) { reject(Error('Testfenster wurde geschlossen.')); return; }
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(Error('Zeitlimit für ' + method));
      }, maxMs);
      pending.set(id, response => {
        clearTimeout(timeout);
        pending.delete(id);
        if (response.error) reject(Error(response.error.message ?? JSON.stringify(response.error)));
        else resolve(response.result);
      });
      try { ws.send(JSON.stringify({id, method, params})); }
      catch (error) { clearTimeout(timeout); pending.delete(id); reject(error); }
    });
  }
  return {
    send, exceptions, close: () => ws.close(),
    async eval(expression, maxMs = 30000) {
      const result = await send('Runtime.evaluate', {expression, awaitPromise:true, returnByValue:true}, maxMs);
      if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    },
  };
}

const electron = "process.getBuiltinModule('module').createRequire(process.execPath)('electron')";
async function start(profile) {
  await mkdir(path.join(profile, 'profile'), {recursive:true});
  const file = path.join(scratch, 'formnaro-' + (++index) + '.log');
  const log = await open(file, 'w');
  let child;
  try {
    child = spawn(executable, ['--formnaro-diagnostics','--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0','--inspect=127.0.0.1:0'], {
      env:{...plainEnv, FORMNARO_DIAGNOSTIC_HOME:profile}, cwd:bundle,
      stdio:['ignore',log.fd,log.fd], detached:true,
    });
  } finally { await log.close(); }
  const session = {child, profile};
  sessions.add(session);
  let spawnError;
  child.once('error', error => { spawnError = error; });
  try {
    const target = await until(async () => {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null || child.signalCode !== null)
        throw Error('Formnaro wurde vor dem Startfenster beendet (' + (child.exitCode ?? child.signalCode) + ').');
      const output = await readFile(file, 'utf8');
      const port = output.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1];
      const main = output.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/)?.[1];
      if (!port || !main) return undefined;
      try {
        const response = await fetch('http://127.0.0.1:' + port + '/json/list', {signal:AbortSignal.timeout(2000)});
        const page = (await response.json()).find(t => t.type === 'page' && t.url.startsWith('file:'));
        return page && {page, main};
      } catch { return undefined; }
    }, 75000, 'Formnaro-Start');
    session.main = await connect(target.main);
    session.page = await connect(target.page.webSocketDebuggerUrl);
    const actualProfile = await session.main.eval(electron + ".app.getPath('userData')");
    assert.equal(await realpath(actualProfile),
      await realpath(path.join(profile,'profile')), 'Testprofil konnte nicht isoliert werden');
    await session.page.send('Runtime.enable');
    await until(() => session.page.eval('window.__cadReady === true'), 120000, 'CAD-Startbildschirm');
    const pageUrl = new URL(target.page.url);
    pageUrl.searchParams.set('test', '1');
    await session.page.send('Page.navigate', {url:pageUrl.href});
    await until(() => session.page.eval('window.__cadReady === true && !!window.__cadTest'), 120000, 'CAD-Testoberfläche');
    return session;
  } catch (error) {
    await stop(session, true);
    throw error;
  }
}

function killGroup(child, signal) {
  if (child.pid && child.exitCode === null && child.signalCode === null)
    try { process.kill(-child.pid, signal); } catch {}
}
async function stop(session, crash = false) {
  if (!session || !sessions.delete(session)) return undefined;
  const {child, page, main} = session;
  if (!crash && main && child.exitCode === null && child.signalCode === null)
    await main.eval(electron + '.app.quit(); true', 2500).catch(() => undefined);
  const exited = () => child.pid === undefined || child.exitCode !== null || child.signalCode !== null;
  let cleanExit = !crash && exited() && child.exitCode === 0;
  if (!crash && !exited()) cleanExit = await until(exited, 12000, 'reguläres Beenden').then(() => child.exitCode === 0, () => false);
  if (!exited()) {
    killGroup(child, 'SIGKILL');
    await until(exited, 5000, 'Ende des Testprozesses').catch(() => undefined);
  }
  page?.close(); main?.close();
  return cleanExit;
}

const args = value => JSON.stringify(value);
function pageEval(session, body, timeout) {
  if (!session) throw unavailable('Das Formnaro-Testfenster steht nicht zur Verfügung.');
  return session.page.eval(`(async () => { const a=window.__cadTest; ${body} })()`, timeout);
}
const snapshot = `const m=a.getModel(); return {id:m.nodes.map(n=>n.id), name:m.name,
  parts:m.nodes.map(n=>({name:n.name,kind:n.kind,stats:n.stats})),
  joints:(m.joints?.joints??[]).map(j=>({id:j.id,value:j.value})), gears:m.joints?.gears??[]};`;
const makeBox = `await a.execute({kind:'batch',commands:[{op:'create',type:'box',size:[7,8,9],pos:[1,2,3],as:'test-box'}]}); await a.settled();`;

async function loadExample(session, name) {
  const bytes = await readFile(path.join(resources, 'examples', name));
  return pageEval(session, `const input=Uint8Array.from(atob(${args(bytes.toString('base64'))}), c=>c.charCodeAt(0));
    await a.openFile(new File([input], ${args(name)})); await a.settled(); ${snapshot}`, 220000);
}
async function modelExport(session, format, ids, assembly = false) {
  const result = await pageEval(session, `const start=performance.now();
    const result=await a.controller.exportModel({format:${args(format)},ids:${args(ids)},stepAssembly:${assembly},
      quality:{deflection:.01,angleDegrees:5}});
    let data=''; for(let i=0;i<result.data.length;i+=32768) data+=String.fromCharCode(...result.data.subarray(i,i+32768));
    return {data:btoa(data),extension:result.extension,seconds:Math.round((performance.now()-start)/100)/10};`, 150000);
  return {...result, data:Buffer.from(result.data,'base64')};
}
function verifyExport(format, bytes, file) {
  if (format === 'step' || format === 'step-assembly') {
    assert.match(bytes.toString('ascii', 0, 40), STEP_HEADER);
    if (format === 'step-assembly') assert.match(bytes.toString('ascii'), /NEXT_ASSEMBLY_USAGE_OCCURRENCE/);
  } else if (format === 'stl') {
    const data = bytes.toString('ascii');
    assert.match(data,/^solid /); assert.match(data,/facet normal/); assert.match(data,/endsolid /);
  } else if (format === 'obj') {
    const obj = command('/usr/bin/unzip', ['-p', file, 'model.obj'], 20000);
    const mtl = command('/usr/bin/unzip', ['-p', file, 'model.mtl']);
    assert.match(obj, /^mtllib model\.mtl$/m); assert.match(obj, /^v /m); assert.match(obj, /^f /m);
    const declared = new Set([...mtl.matchAll(/^newmtl (.+)$/gm)].map(x=>x[1]));
    const used = [...obj.matchAll(/^usemtl (.+)$/gm)].map(x=>x[1]);
    assert.ok(used.length && used.every(x=>declared.has(x)));
    return {vertices:(obj.match(/^v /gm)??[]).length, polygons:(obj.match(/^f /gm)??[]).length, materials:declared.size};
  } else if (format === '3mf') {
    const model = command('/usr/bin/unzip', ['-p',file,'3D/3dmodel.model'], 20000);
    assert.match(model, /<triangle\s/); assert.match(model, /<vertex\s/);
  } else if (format === 'svg') {
    const svg = bytes.toString('utf8');
    assert.match(svg, /<svg[ >]/); assert.match(svg, /<(?:path|polyline|polygon|line)[ >]/);
  } else {
    let source = bytes;
    if (format === 'glb') {
      assert.equal(bytes.toString('ascii',0,4),'glTF'); assert.equal(bytes.readUInt32LE(8), bytes.length);
      source = bytes.subarray(20,20+bytes.readUInt32LE(12));
    }
    const model = JSON.parse(source);
    assert.equal(model.asset.version,'2.0'); assert.ok(model.meshes?.some(mesh=>mesh.primitives?.length));
  }
  return {};
}

async function runChild(exe, arguments_, options, timeout) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, arguments_, {stdio:['ignore','pipe','pipe'], ...options});
    let last = '';
    let expired = false;
    const timer = setTimeout(() => { expired = true; child.kill('SIGKILL'); }, timeout);
    for (const stream of [child.stdout,child.stderr]) stream.on('data', chunk => { last = (last+chunk).slice(-1800); });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0 && !expired) resolve(last);
      else reject(Error(expired ? 'Zeitlimit beim Programmstart' : 'Programm beendet (' + (code ?? signal) + '). ' + clean(last)));
    });
  });
}
async function inspectStep(file, assembly) {
  assert(file, 'STEP-Datei fehlt.');
  const folder = path.join(scratch,'freecad-'+(assembly?'assembly':'single'));
  await mkdir(path.join(folder, 'tmp'), {recursive:true});
  const exe = path.join(resources,'freecad/FreeCAD.app/Contents/Resources/bin/freecadcmd');
  const worker = path.join(folder, 'check.py');
  const output = path.join(folder, 'result.json');
  await writeFile(worker, `import json
from pathlib import Path
import FreeCAD, Part
source = ${args(file)}
if ${assembly?'True':'False'}:
    import Import
    doc = FreeCAD.newDocument()
    Import.insert(source, doc.Name)
    doc.recompute()
    leaves = [obj for obj in doc.Objects if obj.TypeId == 'Part::Feature' and not obj.Shape.isNull()]
    solids = [solid for obj in leaves for solid in obj.Shape.Solids]
    containers = [obj.Label for obj in doc.Objects if obj.TypeId == 'App::Part']
    placements = set(tuple(round(c, 5) for c in obj.Placement.Base) for obj in leaves)
else:
    solids = Part.read(source).Solids
    containers, placements = [], set()
result = dict(freecad='.'.join(FreeCAD.Version()[:3]), solids=len(solids),
              valid=bool(solids) and all(s.isValid() and s.isClosed() for s in solids),
              volume=sum(s.Volume for s in solids), containers=containers, placements=len(placements))
Path(${args(output)}).write_text(json.dumps(result), encoding='utf8')
`);
  await runChild(exe, [worker], {cwd:folder,env:{
    PATH:path.dirname(exe)+':/usr/bin:/bin', HOME:folder, TMPDIR:path.join(folder,'tmp'),
    FREECAD_USER_HOME:folder, FREECAD_USER_DATA:folder, FREECAD_USER_TEMP:path.join(folder,'tmp'),
    QT_QPA_PLATFORM:'offscreen', PYTHONDONTWRITEBYTECODE:'1', PYTHONNOUSERSITE:'1',
  }}, 90000);
  const proof = JSON.parse(await readFile(output,'utf8'));
  assert.ok(proof.valid, 'FreeCAD meldet ungültige oder offene Körper.');
  assert.equal(proof.solids, assembly ? 14 : 2);
  if (assembly) {
    assert.equal(proof.containers.length,4);
    assert.ok(proof.placements >= 7);
  }
  const expected = assembly ? 358543.045871 : shaft.stats.volume;
  assert.ok(Math.abs(proof.volume - expected) < expected * 1e-6, 'FreeCAD-Volumen weicht ab.');
  return proof;
}

async function projectRoundTrip(format) {
  const profile = path.join(scratch, 'projekt-' + format);
  let session;
  try {
    session = await start(profile);
    const before = await loadExample(session, 'schraeggetriebe-6zu1.ocad');
    assert.equal(before.parts.length,10);
    await pageEval(session, makeBox+'return true;', 45000);
    const changed = await pageEval(session, snapshot);
    assert.equal(changed.parts.length,11);
    const filename = 'Formnaro-Test.' + format;
    const saved = await pageEval(session, `const saved=await a.save({format:${args(format)}, automation:true,
      expectedRevision:a.controller.revision(), filename:${args(filename)}}); return saved && {saved:saved.saved,file:saved.file};`, 150000);
    assert.equal(saved?.saved,true);
    const target = saved?.file?.path;
    assert.ok(target, 'Die gespeicherte Projektdatei fehlt.');
    const relative = path.relative(await realpath(profile), await realpath(target));
    assert.ok(relative.startsWith('profile'+path.sep), 'Projekt liegt außerhalb des Testprofils.');
    const contents = await readFile(target);
    assert.ok(contents.length > 1000);
    const close = await stop(session);
    session = undefined;

    session = await start(path.join(scratch, 'oeffnen-' + format));
    const previous = await pageEval(session, snapshot);
    assert.equal(previous.parts.length,0);
    // Import .fnpack via the desktop loader, which resolves geometry blocks.
    const dest = path.join(session.profile,'profile','Projekte',filename);
    await mkdir(path.dirname(dest), {recursive:true});
    await writeFile(dest, contents, {flag:'wx'});
    const after = await pageEval(session, `const response=await window.offlinecadDesktop.listProjects();
      const p=(Array.isArray(response)?response:response.files??response.projects??[]).find(x=>x.name===${args(filename)});
      if(!p) throw Error('Gespeicherte Testdatei fehlt in der Projektliste.');
      await a.openProject(p.id); await a.settled(); ${snapshot}`, 160000);
    assert.deepEqual(after.id,changed.id,'Teile-IDs stimmen nach dem Neuöffnen nicht überein.');
    assert.deepEqual(after.gears,changed.gears,'Kopplungen haben sich verändert.');
    assert.deepEqual(after.joints,changed.joints,'Gelenke haben sich verändert.');
    for (const [i,part] of after.parts.entries()) {
      const expected = changed.parts[i];
      assert.equal(part.name,expected.name);
      assert.equal(part.kind,expected.kind);
      assert.equal(part.stats.solids,expected.stats.solids);
      assert.ok(Math.abs(part.stats.volume-expected.stats.volume) < 1e-6 * Math.max(1,expected.stats.volume),
        'Volumen weicht ab für '+part.name);
      for (const side of ['min','max'])
        assert.ok(part.stats.bounds[side].every((v,k)=>Math.abs(v-expected.stats.bounds[side][k])<0.001),
          'Abmessungen weichen ab für '+part.name);
    }
    if (format==='fnpack') {
      const refs = await pageEval(session,"return a.getModel().nodes.filter(n=>n.brep?.format==='Formnaro-GeometryRef').length;");
      assert.ok(refs > 0,'Das neu geöffnete Paket enthält keine paketgebundene Geometrie.');
    }
    return {teile:after.parts.length,gelenke:after.joints.length,kopplungen:after.gears.length,
      bytes:contents.length,sha256:sha(contents),frischesProfil:true,regulaeresBeenden:close};
  } finally { await stop(session); }
}

async function recovery() {
  const profile = path.join(scratch,'wiederherstellung');
  let session;
  try {
    session = await start(profile);
    const before = await pageEval(session, makeBox+snapshot, 45000);
    assert.equal(before.parts.length,1);
    assert.equal(await pageEval(session,'return await a.requestRecovery();', 45000),true);
    await stop(session,true);
    session = await start(profile);
    const after = await until(async () => {
      const current = await pageEval(session,snapshot);
      return current.parts.length && current;
    },45000,'Wiederherstellung nach simuliertem Absturz');
    assert.deepEqual(after,before);
    return {objekt:after.parts[0].name,identischeGeometrie:true,nurTestprozess:true};
  } finally { await stop(session); }
}

async function checkTheme(session) {
  const set = await pageEval(session, `a.ui.settings.open();
    const select=document.getElementById('settings-theme'); if (!select) throw Error('Darstellung fehlt.');
    select.value='light'; select.dispatchEvent(new Event('change',{bubbles:true}));
    return true;`);
  assert.equal(set,true);
  await until(() => pageEval(session, "return document.documentElement.dataset.theme === 'light';"),10000,'helles Theme');
  await session.page.send('Page.reload');
  await until(() => pageEval(session, "return document.documentElement.dataset.theme === 'light';"),25000,'gespeichertes Theme');
  return 'Hell wurde nach dem Neuladen wiederhergestellt.';
}

let manualDialog;
const manual = [
  ['Finder-Start und Gatekeeper', 'Öffne die offiziell geladene und im Finder entpackte Formnaro.app per Doppelklick. War ein Sicherheitshinweis zu sehen? Öffnete sich die App nach deiner Entscheidung? Den Hinweis gern im Kommentarfeld am Ende beschreiben. Wenn du das Original nicht im Finder entpackt hast, wähle Überspringen.'],
  ['Retina und Fenster', 'Im geöffneten Testmodell kurz das Fenster größer und kleiner ziehen und zoomen. Ist Schrift scharf und bleibt das 3D-Modell vollständig und ohne Flackern sichtbar?'],
  ['Trackpad und Maus', 'Drehe das Testmodell, verschiebe die Ansicht und zoome hinein und wieder hinaus. Wenn vorhanden, probiere kurz Trackpad und Maus.'],
  ['Mehrere Displays', 'Wenn du einen zweiten Monitor hast, ziehe das Testfenster auf ihn und zurück. Stimmen Anzeige, Maßstab und Mausposition?'],
  ['Ruhezustand und Aufwachen', 'Wähle im Apple-Menü „Ruhezustand“, warte kurz und wecke den Mac wieder auf. Prüfe, ob das Testmodell noch sichtbar ist und sich bewegen lässt.'],
  ['Mac-Menü und Tastatur', 'Prüfe, ob das Formnaro-Menü sichtbar ist. Probiere Cmd+Z am Testmodell. Lass die App für die restlichen Aufgaben geöffnet. Gib persönliche Tastatur- oder Menüprobleme im Kommentar an.'],
  ['Externer Datenträger', 'Falls du einen USB-Stick oder eine externe SSD hast, exportiere eine Kopie des Testmodells dorthin. Öffne den Ordner im Finder und kontrolliere, ob die Datei vorhanden ist. Nutze einen neuen Dateinamen.'],
  ['Mikrofon und Datenschutz', 'Falls du die Spracheingabe testen möchtest, probiere sie kurz in der App. Prüfe, ob macOS verständlich nach der Mikrofonfreigabe fragt. Sprich keine vertraulichen Inhalte. Kein Mikrofon oder keine Freigabe gewünscht? Überspringen.'],
];
const osa = String.raw`
on run argv
    set msg to item 1 of argv
    set titleText to item 2 of argv
    set promptKind to item 3 of argv
    tell current application
        activate
        if promptKind is "note" then
            set r to display dialog msg with title titleText default answer "" buttons {"Ohne Kommentar", "Übernehmen"} default button "Übernehmen"
            if button returned of r is "Übernehmen" then return text returned of r
            return ""
        end if
        set r to display dialog msg with title titleText buttons {"Überspringen", "Fehler", "Klappt"} default button "Klappt"
        return button returned of r
    end tell
end run
`;
async function promptUser(title, message, kind = 'check') {
  const task = spawn('/usr/bin/osascript', ['-e',osa,'--',message,title,kind],
    {env:plainEnv,stdio:['ignore','pipe','ignore']});
  manualDialog=task;
  let result='';
  task.stdout.on('data', chunk => { result += chunk; });
  return new Promise(resolve => {
    task.once('error', () => resolve('Überspringen'));
    task.once('close', code => { manualDialog=undefined; resolve(code === 0 ? result.trim() : 'Überspringen'); });
  });
}
async function manualCheck(name, message) {
  if (canceled) return;
  const startedAt = Date.now();
  const answer = await promptUser(name,message + '\n\nDu kannst den Dialog zur Seite schieben und Formnaro anklicken.');
  const status = answer === 'Klappt' ? 'Bestanden' : answer === 'Fehler' ? 'Fehler' : 'Übersprungen';
  rows.push({name,kind:'Geführte Rückmeldung',status,seconds:Math.round((Date.now()-startedAt)/1000),detail:message});
  await saveReport();
}

async function guidedDialogs(session) {
  if (!session) throw unavailable('Das Testfenster steht für die Dialogprüfung nicht bereit.');
  const dir = path.join(scratch,'native');
  await mkdir(dir,{recursive:true});
  // Only steer the initial destination. The real AppKit dialogs still make
  // all user decisions and return the selected filename to Formnaro.
  await session.main.eval(`(() => {
    const d=${electron}.dialog; const path=process.getBuiltinModule('path');
    const save=d.showSaveDialog.bind(d), open=d.showOpenDialog.bind(d);
    globalThis.formnaroTestDialog={base:${args(dir)}, next:null, last:null};
    d.showSaveDialog=async (win, options) => {
      const test=globalThis.formnaroTestDialog;
      const result=await save(win,test.next?{...options,defaultPath:path.join(test.base,test.next)}:options);
      test.last=result; return result;
    };
    d.showOpenDialog=async (win, options) => {
      const test=globalThis.formnaroTestDialog;
      const result=await open(win,{...options,defaultPath:test.base});
      test.last=result; return result;
    };
    return true;
  })()`);
  const actual = async (label, instructions, launch, filename, mode='save') => {
    await check(label, async () => {
      const reply=await promptUser(label,instructions+'\n\nMit «Klappt» öffnet sich der Formnaro-Dateidialog. Mit «Überspringen» wird dieser Punkt ausgelassen.');
      if (reply === 'Überspringen') throw unavailable('Der Tester hat den Punkt übersprungen.');
      if (reply === 'Fehler') throw Error('Der Tester hat einen Fehler gemeldet.');
      await session.main.eval('globalThis.formnaroTestDialog.last=null; globalThis.formnaroTestDialog.next='+args(filename)+'; true');
      await pageEval(session,launch);
      const response=await until(()=>session.main.eval('globalThis.formnaroTestDialog.last'),180000,'Bedienung des nativen Dialogs');
      if (mode === 'cancel') {
        assert.equal(response.canceled,true,'Der Speicherdialog wurde bestätigt statt abgebrochen.');
        assert.equal(await stat(path.join(dir,filename)).then(()=>true,()=>false),false);
        return 'macOS meldete Abbruch. Die Testdatei wurde nicht geschrieben.';
      }
      const file=path.join(dir,filename);
      assert.equal(response.canceled,false,'Der Dialog wurde abgebrochen.');
      if (mode==='open') {
        assert.equal(await realpath(response.filePaths[0]),
          await realpath(file),'Eine andere Datei wurde gewählt.');
        await until(()=>pageEval(session,`return a.activeProjectFile()?.name === ${args(filename)};`),90000,'Laden des Projekts');
        const reopened = await pageEval(session,snapshot);
        assert.equal(reopened.parts.length,1);
        assert.ok(Math.abs(reopened.parts[0].stats.volume-504)<0.001);
        return { datei:filename, teile:1, volumenMm3:reopened.parts[0].stats.volume };
      }
      const bytes=await until(async()=>readFile(file).catch(()=>undefined),20000,'Schreiben der Testdatei');
      assert.ok(bytes.length>100);
      if (filename.endsWith('.zip')) verifyExport('obj',bytes,file);
      return {datei:filename,byte:bytes.length,sha256:sha(bytes)};
    },'Geführt, Datei automatisch geprüft');
  };
  const objClick = `a.select(a.getModel().nodes.map(n=>({rootId:n.id,path:[]})));
    a.actions.export();
    const format=document.getElementById('export-format');
    format.value='obj'; format.dispatchEvent(new Event('change',{bubbles:true}));
    document.getElementById('export-scope').value='selection';
    document.getElementById('export-confirm').click(); return true;`;
  await actual('Speicherdialog abbrechen','Drücke im macOS-Speicherdialog die Escape-Taste oder klicke auf „Abbrechen“.',objClick,'Dieser-Export-wird-abgebrochen.zip','cancel');
  await actual('OBJ im nativen Dialog speichern','Klicke im Speicherdialog auf „Sichern“. Name und Ordner sind schon ausgewählt.',objClick,'Größe-Objekt.zip');
  for (const format of ['ocad','fnpack']) {
    const filename='Formnaro-Dialogtest.'+format;
    await actual(format+' im nativen Dialog speichern','Klicke im Speicherdialog auf „Sichern“. Name und Ordner sind schon ausgewählt.',
      `void a.save({format:${args(format)},saveAs:true}); return true;`,filename);
    if (await stat(path.join(dir,filename)).then(()=>true,()=>false)) {
      await actual(format+' im nativen Dialog öffnen','Wähle im Öffnen-Dialog die Datei „'+filename+'“ und klicke auf „Öffnen“.',
        'void a.openProject(); return true;',filename,'open');
    } else skip(format+' im nativen Dialog öffnen','Die Beispieldatei wurde im vorigen Schritt nicht gespeichert.');
  }
}

let signalInProgress = false;
for (const signal of ['SIGINT','SIGTERM','SIGHUP']) process.on(signal, () => {
  if (signalInProgress) return;
  signalInProgress=true;
  canceled=true;
  manualDialog?.kill();
  for (const session of sessions) killGroup(session.child,'SIGKILL');
  rows.push({name:'Testlauf',kind:'System',status:'Offen',seconds:0,detail:'Durch den Tester beendet. Der Bericht enthält die bis dahin geprüften Punkte.'});
  void saveReport().finally(()=>process.exit(130));
});

await saveReport();
try {
  assert.equal(process.platform,'darwin');
  assert.equal(process.arch,'arm64');
  const build = await check('Paketidentität und Bestandteile', async () => {
    const build=JSON.parse(await readFile(path.join(bundle,'BUILD-MACOS.json'),'utf8'));
    assert.equal(build.version,'0.157.1'); assert.equal(build.revision,'r3'); assert.equal(build.arch,'arm64');
    for (const f of ['app.asar','freecad/FreeCAD.app/Contents/Resources/bin/freecadcmd','converter/Formnaro-Konverter']) {
      assert.ok((await fileStat(path.join(resources,f))).isFile(), f+' fehlt.');
    }
    const examples=(await readdir(path.join(resources,'examples'))).filter(f=>f.endsWith('.ocad'));
    assert.ok(examples.length >= 3);
    return {build:build.revision,arch:build.arch,freecad:build.freecadVersion,beispiele:examples};
  });
  assert.ok(build, 'Das r3-Paket konnte nicht verifiziert werden.');

  await check('App-Start, Darstellung und macOS-Menü', async () => {
    app=await start(path.join(scratch,'export'));
    const graphics=await pageEval(app,`const canvas=document.querySelector('#viewport canvas')??document.querySelector('canvas');
      const gl=canvas?.getContext('webgl2'); const info=gl?.getExtension('WEBGL_debug_renderer_info');
      return {webgl2:!!gl,renderer:info?gl.getParameter(info.UNMASKED_RENDERER_WEBGL):null,
        pixelRatio:devicePixelRatio,theme:document.documentElement.dataset.theme,title:document.title};`);
    assert.equal(graphics.webgl2,true,'WebGL2 fehlt.');
    assert.equal(graphics.theme,'dark','Der Erststart war nicht dunkel.');
    const menu=await app.main.eval(electron+".Menu.getApplicationMenu()?.items.map(m=>m.role || m.label)");
    assert.ok(menu?.length >= 2,'macOS-Menüs fehlen.');
    return {...graphics, menues:menu, testprofilIsoliert:true};
  });
  let exportSessionUsable=!!app;
  await check('Schräggetriebe öffnen und Gelenke bewegen',async()=>{
    assert.ok(app,'Startprüfung fehlgeschlagen.');
    gearbox=await loadExample(app,'schraeggetriebe-6zu1.ocad');
    assert.deepEqual([gearbox.parts.length,gearbox.joints.length,gearbox.gears.length],[10,3,2]);
    const pose=await pageEval(app,`const m=a.getModel(), j=m.joints.joints.find(item=>item.id==='gear-joint-0');
      a.select([{rootId:j.childId,path:[]}]); a.actions.joints();
      const input=document.querySelector('#joint-motion input[data-joint-id="gear-joint-0"]');
      input.value='120'; input.dispatchEvent(new Event('input',{bubbles:true}));
      await new Promise(resolve=>setTimeout(resolve,450));
      document.getElementById('joint-apply').click();
      for(let i=0;i<600&&a.jointsUI.state();i++) await new Promise(resolve=>setTimeout(resolve,100));
      await a.settled(); return a.getModel().joints.joints.map(item=>Math.round(item.value));`,100000);
    assert.deepEqual(pose,[120,-60,20]);
    shaft=await pageEval(app,`const m=a.getModel(), node=m.nodes.find(n=>n.id===m.joints.joints[0].childId);
      return {id:node.id,name:node.name,stats:node.stats};`);
    assert.match(shaft.name,/Antriebswelle/);
    return {teile:10, gelenke:3, kopplungen:2, gelenkstellung:pose};
  });
  const saved = new Map();
  for (const format of ['obj','stl','gltf','glb','3mf','svg','step','step-assembly']) {
    await check('Export und Dateiinhalt · '+format, async()=>{
      if (!shaft || !exportSessionUsable) throw unavailable('Das Exportmodell oder der CAD-Worker ist nicht verfügbar.');
      let result;
      try {
        if (format==='svg') {
          const svg=await pageEval(app,`const result=await a.controller.query('svgProjection',{
            ids:[${args(shaft.id)}],frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],tolerance:.01}); return result.svg;`,90000);
          result={extension:'svg',data:Buffer.from(svg)};
        } else {
          result=await modelExport(app,format==='step-assembly'?'step':format,
            format==='step-assembly'?undefined:[shaft.id],format==='step-assembly');
        }
      } catch(error) {
        if (error.message.includes('Zeitlimit')) exportSessionUsable=false;
        throw error;
      }
      const file=path.join(scratch,format+'.'+result.extension);
      await writeFile(file,result.data);
      const proof=verifyExport(format,result.data,file);
      saved.set(format,file);
      return {bytes:result.data.length,sha256:sha(result.data),berechnungSekunden:result.seconds,...proof};
    });
  }
  await check('FreeCAD · STEP-Antriebswelle',async()=> {
    if(!saved.has('step')) throw unavailable('Der STEP-Export konnte nicht geprüft werden.');
    return inspectStep(saved.get('step'),false);
  });
  await check('FreeCAD · STEP-Baugruppe',async()=>{
    if(!saved.has('step-assembly')) throw unavailable('Der STEP-Baugruppenexport konnte nicht geprüft werden.');
    return inspectStep(saved.get('step-assembly'),true);
  });
  await check('Themenwechsel und gespeicherte Ansicht',async()=>{
    if (!app || !exportSessionUsable) throw unavailable('Formnaro ist nach dem Export nicht verfügbar.');
    return checkTheme(app);
  });
  await check('Rendererstabilität und reguläres Beenden',async()=>{
    if (!app) throw unavailable('Formnaro wurde nicht gestartet.');
    const exceptions=app.page.exceptions.slice(0,5);
    const graceful=await stop(app);
    app=undefined;
    assert.ok(graceful, 'Formnaro reagierte nicht rechtzeitig auf Beenden. Nur der Testprozess wurde geschlossen.');
    assert.deepEqual(exceptions,[],'Renderer meldete Fehler.');
    return 'Testfenster schloss sich regulär.';
  });

  await check('CAD-Grundfunktionen · Erzeugen, Kopieren, Löschen, Undo und Redo',async()=>{
    let session;
    try {
      session=await start(path.join(scratch,'grundfunktionen'));
      return await pageEval(session,`${makeBox}
        const counts=[],count=()=>a.getModel().nodes.length,wait=()=>a.settled();
        const box=a.getModel().nodes[0];
        if(Math.abs(box.stats.volume-504)>0.001) throw Error('Quader-Volumen falsch');
        counts.push(count()); a.select([{rootId:box.id,path:[]}]); await a.duplicate(); await wait(); counts.push(count());
        await a.actions.undo(); await wait(); counts.push(count());
        await a.actions.redo(); await wait(); counts.push(count());
        const nodes=a.getModel().nodes;
        await a.execute({kind:'batch',commands:[{op:'delete',target:{rootId:nodes[1].id,path:[]}}]}); await wait(); counts.push(count());
        if (counts.join(',')!=='1,2,1,2,1') throw Error('Unplausible Teilezahlen: '+counts);
        return {teilezahlen:counts,volumenMm3:box.stats.volume};`,90000);
    } finally { await stop(session); }
  });

  await check('CAD-Modellierung · Skizze, Aufpolstern, Verschieben und Bohrung',async()=>{
    let session;
    try {
      session=await start(path.join(scratch,'modellierung'));
      return await pageEval(session,`const run=commands=>a.execute({kind:'batch',commands});
        await run([{op:'sketch',name:'Rechteck-Testprofil',sketch:{version:1,kind:'rectangle',
          variables:[],dimensions:{width:'20',depth:'10',height:'6'},points:[]}}]);
        const profile=a.getModel().nodes[0];
        if(Math.abs(profile.stats.volume-1200)>.01) throw Error('Skizzenkörper hat ein falsches Volumen.');
        await run([{op:'transform',target:profile.id,translate:[25,0,0],space:'world'}]);
        const moved=a.getModel().nodes[0];
        if(Math.abs(moved.transform[12]-profile.transform[12]-25)>.001) throw Error('Körper wurde nicht um 25 mm verschoben.');
        await run([{op:'create',type:'box',size:[20,20,10],as:'body'},
          {op:'create',type:'cylinder',size:[4,4,20],solid:false,as:'hole'},
          {op:'group',targets:['$body','$hole'],as:'bohrung'}]);
        await a.settled();
        const solid=a.getModel().nodes.at(-1), expected=4000-40*Math.PI;
        if(Math.abs(solid.stats.volume-expected)>.01) throw Error('Das Volumen der Bohrung stimmt nicht: '+solid.stats.volume);
        return {skizzeVolumenMm3:profile.stats.volume,verschobenMm:25,gebohrterKoerperVolumenMm3:solid.stats.volume};`,90000);
    } finally { await stop(session); }
  });

  for (const name of ['atlas-5.ocad','solid-schraubstock.ocad']) {
    await check('Beispiel und 3D-Anzeige · '+name,async()=>{
      let session;
      try {
        session=await start(path.join(scratch,'beispiel-'+name));
        const model=await loadExample(session,name);
        assert.ok(model.parts.length>0 && model.parts.some(p=>p.stats?.bounds));
        const canvas=await pageEval(session,`const c=document.querySelector('#viewport canvas')??document.querySelector('canvas');
          return {width:c?.width,height:c?.height};`);
        assert.ok(canvas.width > 0 && canvas.height > 0);
        return {teile:model.parts.length,gelenke:model.joints.length,canvas};
      } finally { await stop(session); }
    });
  }
  await check('STL importieren und den mitgelieferten Konverter ausführen', async()=>{
    let session;
    try {
      session=await start(path.join(scratch,'stl-import'));
      const name='gehaeuse-mit-randfase.stl';
      const source=await readFile(path.join(resources,'converter','examples',name));
      return await pageEval(session,`const bytes=Uint8Array.from(atob(${args(source.toString('base64'))}),c=>c.charCodeAt(0));
        await a.importFile(new File([bytes],${args(name)}),{asMesh:true,autoMeshRepair:false});
        await a.settled();
        if(!a.getModel().nodes.some(node=>node.kind==='mesh')) throw Error('STL erzeugte kein Netzteil.');
        if(!window.offlinecadDesktop.analyseStl) throw Error('Der mitgelieferte STL-Konverter ist nicht erreichbar.');
        const {analysis}=await window.offlinecadDesktop.analyseStl({id:'stl-standardtest',name:${args(name)},bytes});
        if(!analysis?.faces?.length||!analysis?.vertices?.length) throw Error('Der Konverter lieferte keine Netzanalyse.');
        return {netzImportiert:true,analysierteDreiecke:analysis.faces.length,netzpunkte:analysis.vertices.length};`,90000);
    } finally { await stop(session); }
  });

  await check('Projekt speichern und neu öffnen · .ocad',()=>projectRoundTrip('ocad'),'Automatisch über Projektfunktionen');
  await check('Projekt speichern und neu öffnen · .fnpack',()=>projectRoundTrip('fnpack'),'Automatisch über Projektfunktionen');
  await check('Autosave und Wiederherstellung nach simuliertem Absturz',recovery);
  await check('Defekte Projektdatei wird abgelehnt',async()=>{
    let session;
    try {
      session=await start(path.join(scratch,'defekt'));
      const proof=await pageEval(session,`try {
        await a.openFile(new File(['{"nodes":['], 'defekt.ocad')); return {rejected:false};
      } catch {return {rejected:true,ready:window.__cadReady===true,parts:a.getModel().nodes.length};}`);
      assert.deepEqual(proof,{rejected:true,ready:true,parts:0});
      return proof;
    } finally { await stop(session); }
  });

  if (mode==='guided') {
    await check('Testfenster für den geführten Block',async()=>{
      app=await start(path.join(scratch,'sichtpruefung'));
      // Bring the test app to the foreground without sending any keystrokes or
      // asking for macOS Accessibility/Automation permission.
      await app.main.eval(`${electron}.app.focus({steal:true}); true`);
      await pageEval(app,makeBox+'return true;',45000);
      return 'Ein Testquader ist geöffnet. Ab jetzt folgen alle Bedienaufgaben.';
    });
    try { await guidedDialogs(app); }
    catch (error) {
      rows.push({name:'Native Dialoge',kind:'Geführt',status:'Offen',seconds:0,detail:clean(error.message)});
      await saveReport();
    }
    for (const [label,message] of manual) await manualCheck(label,message);
    if (!canceled) {
      const note=await promptUser('Kommentar zum Test','Wenn etwas nicht geklappt hat, kannst du hier einen kurzen Hinweis für deinen Kollegen eintragen. Bitte keine persönlichen Daten oder Projektinhalte angeben.','note');
      if (note.trim() && note !== 'Überspringen') {
        rows.push({name:'Kommentar',kind:'Geführte Rückmeldung',status:'Hinweis',seconds:0,detail:clean(note).slice(0,1200)});
      }
    }
  } else {
    skip('Geführter Block','Finder-Erststart, Retina, Trackpad, externe Anzeige, Ruhezustand, Tastatur, USB, Mikrofon und native Dateidialoge wurden ausgelassen.');
  }
} catch (error) {
  rows.push({name:'Testlauf',kind:'System',status:'Fehler',seconds:0,detail:clean(error.message)});
} finally {
  for (const session of [...sessions]) await stop(session);
  await saveReport();
}

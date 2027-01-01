// External test helper, excluded from packaged applications by portable-runtime-policy.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

exports.verifyU05 = async (win, { directory, files }) => {
  const cfg = JSON.parse(fs.readFileSync(path.join(directory, 'case.json'), 'utf8'));
  const web = win.webContents;
  const run = (body) => web.executeJavaScript('(async()=>{const a=window.__cadTest;' + body + '})()');
  const checks = [];
  const snapshot = async (name) => {
    const image = await web.capturePage();
    assert(!image.isEmpty());
    fs.writeFileSync(path.join(directory, name + '.png'), image.toPNG());
    return image;
  };
  async function step(name, details = {}) {
    checks.push({ name, ...details });
    fs.writeFileSync(path.join(directory, 'steps.json'), JSON.stringify(checks, null, 2));
    if (cfg.visible) {
      await run(`
        let el=document.querySelector('#release-note');
        if(!el){
          el=document.createElement('div'); el.id='release-note';
          el.style.cssText='position:fixed;bottom:28px;left:50%;transform:translateX(-50%);z-index:2147483647;padding:12px 18px;background:#082937;color:#fff;border:2px solid #08baaa;border-radius:8px;font:600 16px Segoe UI;pointer-events:none;white-space:nowrap';
          document.body.appendChild(el);
        }
        el.textContent=${JSON.stringify(cfg.title + '   ·   ' + name)};
      `);
      await delay(1100);
    }
  }
  async function until(fn, timeout, message) {
    const start = Date.now();
    while (!(await fn())) {
      if (Date.now() - start > timeout) throw Error(message);
      await delay(200);
    }
  }
  async function save(format, filename) {
    files.save = path.join(directory, filename);
    assert(await run(`return (await a.save({saveAs:true,format:${JSON.stringify(format)}})).saved`));
    assert(fs.statSync(files.save).size > 0);
  }
  const autosave = path.join(directory, 'Daten', 'Paket-Autosicherung.fnpack');
  const stamp = () => ({
    hash: createHash('sha256').update(fs.readFileSync(autosave)).digest('hex'),
    time: fs.statSync(autosave).mtimeMs,
  });
  async function initBox() {
    await run(`await a.resetProject();await a.settled();
      await a.execute({kind:'batch',commands:[{op:'create',type:'box',size:[21,23,25],pos:[0,0,12.5]}]});
      await a.settled()`);
    assert.equal(await run('return a.getModel().nodes.length'), 1);
  }
  async function conflict() {
    await initBox();
    await save('fnpack', 'Start.fnpack');
    assert(await run('return a.recovery.write(a.serializeWorkspace(),{version:a.getModel().version})'));
    const initial = stamp();
    await step('Änderung automatisch sichern');
    await run('await a.mutate(d=>{d.nodes[0].name="Konflikttest"},"Umbenennen");await a.settled()');
    await until(
      () => fs.existsSync(autosave) && stamp().hash !== initial.hash,
      15000,
      'Autosicherung nicht aktualisiert',
    );
    // The disk write may be visible before the renderer receives its result.
    await until(() => run('return !a.recovery.isWriting()'), 15000, 'Autosicherung nicht abgeschlossen');
    await step('Externe Änderung simulieren');
    const before = stamp();
    const t = new Date(Date.now() - 60000);
    fs.utimesSync(autosave, t, t);
    const external = stamp();
    assert.notEqual(before.time, external.time);
    assert.equal(before.hash, external.hash);
    const failure = await run(
      'try{await a.recovery.write(a.serializeWorkspace(),{version:a.getModel().version})}catch(e){return e.message}',
    );
    assert.match(failure, /inzwischen geändert/);
    assert(await run('return a.recovery.blocked()'));
    const flush = () => run('return window.__formnaroFlushRecovery()');
    assert.equal(await flush(), false);
    win.close();
    await delay(700);
    assert(!win.isDestroyed());
    await step('Schließen mit ungespeicherten Änderungen verhindert');
    await snapshot('Konflikt');
    await save('fnpack', 'Manuell.fnpack');
    assert.equal(await flush(), true);
    await run('a.view.setView("front");await a.view.renderReady()');
    assert.equal(await flush(), false);
    await step('Neue Ansicht erkannt, erneut speichern');
    assert(await run('return (await a.save()).saved'));
    assert.equal(await flush(), true);
    assert.deepEqual(stamp(), external);
    await step('Fremde Sicherung erhalten, regulär schließen', { external });
  }
  async function cycles() {
    await initBox();
    await step('20 Änderungen mit Rückgängig, Wiederholen und Speichern');
    for (let i = 1; i <= 20; i++) {
      const name = 'Teil ' + i;
      const result = await run(`
        const previous=a.getModel().nodes[0].name;
        await a.mutate(d=>{d.nodes[0].name=${JSON.stringify(name)}},"Änderung");
        await a.settled();await a.controller.undo();await a.settled();
        const restored=a.getModel().nodes[0].name===previous;
        await a.controller.redo();await a.settled();
        return [restored,a.getModel().nodes[0].name]`);
      assert.deepEqual(result, [true, name]);
      if (i % 5 === 0) {
        await save('fnpack', 'Zyklus-' + i + '.fnpack');
        await step(i + ' von 20 Änderungen gespeichert');
      }
    }
    await save('ocad', 'Stand.ocad');
    assert.equal(JSON.parse(fs.readFileSync(files.save, 'utf8')).nodes[0].name, 'Teil 20');
    await step('Ungespeicherte Änderung beim Schließen sichern');
    await run('await a.mutate(d=>{d.nodes[0].name="Beim Schließen"},"Schlussänderung");await a.settled()');
  }
  async function reopen() {
    for (const [file, expected] of [
      ['Zyklus-20.fnpack', 'Teil 20'],
      ['Stand.ocad', 'Teil 20'],
      ['Autosicherung.ocad', 'Beim Schließen'],
      ['Manuell.fnpack', 'Konflikttest'],
    ]) {
      files.save = path.join(directory, file);
      await step(file + ' in neuem Prozess prüfen');
      const result = await run(`const ok=await a.openProject();await a.settled();
        const nodes=a.getModel().nodes;return [ok,nodes.length,nodes[0]?.name,nodes[0]?.recipe?.size]`);
      assert.deepEqual(result, [true, 1, expected, [21, 23, 25]]);
    }
    // Damage an indexed copy only. A failed open must be atomic, including
    // the active file and history, so a later Save cannot target the bad copy.
    const damaged = fs.readFileSync(files.save);
    damaged[64] ^= 1;
    files.save = path.join(directory, 'Defekt.fnpack');
    fs.writeFileSync(files.save, damaged);
    await step('Beschädigtes Paket abweisen');
    const result = await run(`
      const state=()=>JSON.stringify([a.controller.revision(),a.activeProjectFile(),a.undoDepth(),a.serialize()]);
      const before=state();
      let error='';
      try { await a.openProject(); } catch(e) { error=e.message; }
      await a.settled();
      return {error,unchanged:state()===before};
    `);
    assert.match(result.error, /Prüfsumme|Index|checksum/i);
    assert(result.unchanged, 'Projekt nach Lesefehler verändert');
    assert(fs.readFileSync(files.save).equals(damaged));
    await step('Aktives Projekt und Rückgängig-Verlauf erhalten');
  }
  async function legacy() {
    for (const [file, count, joints] of [
      ['schraeggetriebe-6zu1.ocad', 10, 3],
      ['atlas-5.ocad', 144, 78],
      ['solid-schraubstock.ocad', 2, 0],
    ]) {
      files.save = path.join(directory, file);
      await step('Altes Projekt öffnen · ' + file);
      const original = fs.readFileSync(files.save);
      const result = await run(`const ok=await a.openProject();await a.settled();
        const p=a.getModel();return [ok,p.nodes.length,p.joints?.joints.length??0]`);
      assert.deepEqual(result, [true, count, joints]);
      assert(fs.readFileSync(files.save).equals(original));
      await step(file + ' unverändert · ' + count + ' Bauteile');
    }
  }
  async function example() {
    const { id, nodes, joints, followCables } = cfg.example;
    const selector = JSON.stringify('[data-example="' + id + '"]');
    await until(
      () => run(`const b=document.querySelector(${selector});return b&&!b.disabled&&b.getClientRects().length>0`),
      20000,
      'Startkarte fehlt: ' + id,
    );
    const cards = await run('return [...document.querySelectorAll("[data-example]")].map(b=>b.dataset.example)');
    assert.deepEqual(cards, cfg.cards);
    assert(
      await run(
        'return [...document.querySelectorAll(".welcome-example[data-example] img")].every(i=>i.complete&&i.naturalWidth>0)',
      ),
    );
    await step('Beispiel mit ' + nodes + ' Bauteilen öffnen', { cards });
    if (id === 'vise') await snapshot('Startseite');
    await run(`document.querySelector(${selector}).click()`);
    await until(() => run('return a.getModel().nodes.length>0'), 360000, 'Kein Modell geladen');
    const info = await run(`
      await a.settled();await a.view.renderReady();
      const p=a.getModel();
      return {nodes:p.nodes.length,joints:p.joints.joints.length,followCables:p.followCables?.length??0,
        drives:p.joints.drives.length,gears:p.joints.gears.length,active:a.activeProjectFile(),
        revision:a.controller.revision()}`);
    assert.equal(info.active, null);
    assert.deepEqual(
      [info.nodes, info.joints, info.followCables, info.drives, info.gears],
      [nodes, joints, followCables, cfg.example.drives, cfg.example.gears],
    );
    await step(nodes + ' Bauteile, ' + joints + ' Gelenke geladen', info);
    await delay(500);
    const image = await snapshot('Modell');
    const { width, height } = image.getSize();
    const colors = new Set();
    const bitmap = image.toBitmap();
    for (let y = Math.floor(height * 0.38); y < height * 0.78; y += 3) {
      for (let x = Math.floor(width * 0.24); x < width * 0.72; x += 3) {
        const i = (y * width + x) * 4;
        colors.add((bitmap[i] >> 4) * 256 + (bitmap[i + 1] >> 4) * 16 + (bitmap[i + 2] >> 4));
      }
    }
    assert(colors.size >= 12, 'Leere oder einfarbige Modellansicht');
    await step('Modellansicht geprüft', { colors: colors.size });
    if (id === 'robot') {
      const player = 'document.querySelector("#cad-motion-player")';
      const clock = player + '.querySelector("output")';
      const play = player + '.querySelector("[data-motion-start]")';
      assert.match(await run('return ' + play + '.textContent'), /Play/);
      const start = await run('const t=' + clock + '.textContent;' + play + '.click();return t');
      await until(
        () =>
          run(
            'return ' + player + '.classList.contains("playing")&&' + clock + '.textContent!==' + JSON.stringify(start),
          ),
        60000,
        'Bewegung startet nicht',
      );
      await step('Bewegungsfolge läuft, Stopp prüfen');
      await run(play + '.click()');
      await until(() => run('return !' + player + '.classList.contains("playing")'), 30000, 'Bewegung stoppt nicht');
    }
    if (id === 'vise') {
      const nut = await run('return a.getModel().nodes.find(n=>n.recipe?.params?.kind==="nut")?.id');
      assert(nut);
      const counts = [];
      for (const [deflection, angleDegrees] of [
        [0.01, 5],
        [0.02, 8],
        [0.005, 3],
        [0.003, 5],
        [0.04, 12],
      ]) {
        await step('STL der Mutter bei ' + deflection + ' mm / ' + angleDegrees + '°');
        const options = { format: 'stl', ids: [nut], quality: { deflection, angleDegrees } };
        const stl = await run(`const r=await a.controller.exportModel(${JSON.stringify(options)});
          return new TextDecoder().decode(r.data)`);
        counts.push(checkSTL(stl));
      }
      assert(new Set(counts.map((c) => c.triangles)).size > 1, 'Export ignoriert Qualitätsvorgabe');
      await step('Fünf geschlossene STL-Netze', { counts });
    }
    assert.equal(await run('return a.controller.revision()'), info.revision);
    if (cfg.visible) await delay(4000);
  }
  try {
    if (cfg.visible) {
      win.setAlwaysOnTop(true);
      win.show();
      win.focus();
    }
    assert.equal(web.isOffscreen(), !cfg.visible);
    if (cfg.visible) assert(win.isVisible());
    const label = await run('await a.settled();return document.getElementById("app-version").textContent');
    assert.equal(label, cfg.label);
    await step('Paket erkannt', { label, offscreen: web.isOffscreen(), visible: win.isVisible() });
    const cases = { conflict, cycles, reopen, example, legacy };
    assert(Object.hasOwn(cases, cfg.kind));
    await cases[cfg.kind]();
    if (cfg.kind !== 'cycles') await step('Prüfung abgeschlossen, Fenster schließt');
    return { ok: true, checks };
  } catch (error) {
    await snapshot('Fehler').catch(() => {});
    fs.writeFileSync(path.join(directory, 'failure.txt'), String(error.stack));
    throw error;
  }
};

// Independent ASCII STL readback. Match the two oriented uses of each seam,
// including vertices duplicated by the individual native BRep faces.
function checkSTL(stl) {
  const vertices = new Map(),
    edges = new Map();
  let volume = 0,
    triangles = 0,
    face = [];
  for (const line of stl.split('\n')) {
    if (!line.startsWith('vertex ')) continue;
    const p = line.split(/\s+/).slice(1).map(Number);
    assert(p.length === 3 && p.every(Number.isFinite));
    const key = p.map((v) => Math.round(v * 1e5)).join(',');
    if (!vertices.has(key)) vertices.set(key, vertices.size);
    face.push({ p, id: vertices.get(key) });
    if (face.length < 3) continue;
    for (let j = 0; j < 3; j++) {
      const a = face[j].id,
        b = face[(j + 1) % 3].id;
      assert.notEqual(a, b, 'Entartete Dreieckskante');
      const k = Math.min(a, b) + ':' + Math.max(a, b);
      const edge = edges.get(k) ?? { n: 0, sum: 0 };
      edge.n++;
      edge.sum += a < b ? 1 : -1;
      edges.set(k, edge);
    }
    const [[a, b, c], [d, e, f], [g, h, i]] = face.map((v) => v.p);
    volume += (a * (e * i - f * h) + b * (f * g - d * i) + c * (d * h - e * g)) / 6;
    triangles++;
    face = [];
  }
  assert(triangles > 0 && !face.length);
  for (const edge of edges.values()) assert(edge.n === 2 && edge.sum === 0, 'Offene oder falsch orientierte STL-Kante');
  assert(Math.abs(volume - 5337.855) < 5337.855 * 0.005, 'Muttervolumen außerhalb 0,5 %: ' + volume);
  return { triangles, volume };
}

exports.checkSTL = checkSTL;

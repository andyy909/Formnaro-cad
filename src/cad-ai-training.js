import { advanceReply, bareReply } from './cad-ai-replies.js';
import datumSamples from '../ai/training/datum.json';
import samples from '../ai/training/survey.json';
import workshop from '../ai/training/workshop.json';
import cases from '../ai/training/core.json';
import pairs from '../ai/training/pairs.json';
import roadmap from '../ai/training/roadmap.json';
import { FORMNARO_VERSION, FORMNARO_BUILD_LABEL } from './version.js';
import './cad-ai-training.css';

const specialties = {
  through: 'Durchgangsbohrungen',
  blind: 'Sacklöcher',
  thread: 'Gewinde',
  tap: 'Gewindeschnitt',
  xy: 'Bohrpositionen',
  sleeve: 'Distanzhülsen DE/EN',
  workshop: 'Szenenübungen DE/EN',
  survey: 'Bauteilprüfung DE/EN',
  datum: 'Plattenbezug DE/EN',
  clarify: 'Rückfragen',
  dialog: 'Mehrere Rückfragen',
  reply: 'Kombinierte Antworten',
  clarifyEn: 'Einzelne Rückfragen auf Englisch',
  dialogEn: 'Mehrere Rückfragen auf Englisch',
  replyEn: 'Kombinierte Antworten auf Englisch',
};
const learns = (r) => r?.mode === 'train' || r?.mode === 'module';
const taskCount = (r, phase) => r.modules?.total ?? r[phase].total + (r.adaptive?.[phase].total || 0);
const number = (n) => Number(n).toLocaleString('de-DE', { maximumFractionDigits: 1 });
const duration = (n) =>
  !Number.isFinite(n) ? '–' : n < 60 ? Math.round(n) + ' s' : Math.floor(n / 60) + ' min ' + Math.floor(n % 60) + ' s';
const date = (t) => new Date(t).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
const body = (c) =>
  !c
    ? 'Kein Einzelbefehl'
    : c.op === 'sleeve'
      ? 'Hülse · außen Ø' +
        c.outer +
        ' · ' +
        (c.wall ? 'Wand ' + c.wall : 'innen Ø' + c.inner) +
        ' · Länge ' +
        c.length +
        ' mm'
      : ['pilot', 'bore'].includes(c.op)
        ? 'Prüfplatte · X' +
          c.x +
          ' Y' +
          c.y +
          ' · ' +
          (c.op === 'pilot'
            ? 'Kernloch M' + c.diameter + ' · ' + (c.hand === 'left' ? 'links' : 'rechts')
            : 'Ø' + c.diameter + ' mm · ' + (c.depth ? c.depth + ' mm tief' : 'durchgehend'))
        : c.op === 'tap'
          ? (c.target === 'plate' ? 'Platte' : 'Block') +
            ' · M' +
            c.diameter +
            ' × ' +
            Number(c.pitch).toLocaleString('de-DE') +
            ' · ' +
            (c.hand === 'left' ? 'links' : 'rechts') +
            ' · ' +
            (c.depth ? c.depth + ' mm tief' : 'durchgehend')
          : c.op === 'thread'
            ? (c.kind === 'nut' ? 'Rundmutter' : 'Außengewinde') +
              ' · M' +
              c.diameter +
              ' × ' +
              Number(c.pitch).toLocaleString('de-DE') +
              ' · ' +
              c.length +
              ' mm · ' +
              (c.hand === 'left' ? 'links' : 'rechts')
            : c.op === 'drill'
              ? (c.depth ? 'Sackloch' : 'Durchgangsbohrung') +
                ' · Ø' +
                c.diameter +
                ' mm' +
                (c.depth ? ' · ' + c.depth + ' mm tief' : '')
              : { box: 'Quader', sphere: 'Kugel', cylinder: 'Zylinder' }[c.type] + ' · ' + c.size.join(' × ') + ' mm';
const pct = (x, n) => (n ? number((100 * x) / n) + ' %' : '–');
const phases = {
  load: 'Modell laden',
  loaded: 'Modell bereit · Beispiele vorbereiten',
  encode: 'Trainingssätze vorbereiten',
  before: 'Vorher prüfen',
  train: 'Gewichte trainieren',
  saved: 'Neue Gewichte laden',
  after: 'Ergebnis prüfen',
  clarify: 'Rückfragen prüfen',
  dialog: 'Dialoge prüfen',
  reply: 'Antworten prüfen',
  language: 'Freie Sprache einzeln prüfen',
  transfer: 'Zusätzliche Sprachtests',
  ask: 'Messwerkzeug wählen',
  geometry: 'Körper im CAD-Kern prüfen',
  done: 'Abgeschlossen',
  error: 'Fehler',
  stopped: 'Abgebrochen',
  answer: 'Antwort erhalten',
};
const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (cls) n.className = cls;
  return n;
};
function chart(canvas, values) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!values.length) return;
  const max = Math.max(...values, 0.001);
  ctx.beginPath();
  values.forEach((v, i) =>
    ctx.lineTo(
      (i * canvas.width) / Math.max(values.length - 1, 1),
      canvas.height - 4 - (v / max) * (canvas.height - 8),
    ),
  );
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#22a994';
  ctx.stroke();
}
export function mountTraining(root, api, localAI) {
  const tab = el('button', 'KI trainieren');
  tab.dataset.tab = 'training';
  tab.setAttribute('aria-selected', 'false');
  root.querySelector('.lab-nav').prepend(tab);
  const pane = el('section', undefined, 'lab-pane learn');
  pane.dataset.pane = 'training';
  pane.hidden = true;
  root.querySelector('.lab-body').prepend(pane);
  pane.innerHTML = `
 <div class="lt-line"><div><h2>Meine Modelle</h2><p>Lokales Training · Qwen3-0.6B · LoRA · Labor ${FORMNARO_VERSION}-${FORMNARO_BUILD_LABEL}</p></div>
 <div class="lt-buttons"><button data-lt="scan" title="Sucht im lokalen Modellordner nach neuen Trainingsständen">KI-Updates suchen</button><button data-lt="folder">Modellordner öffnen</button><button class="lab-primary" data-lt="jump">Training einrichten ↓</button></div></div>
 <div class="lt-line lt-update" data-lt="update" hidden><div role="status"><strong data-lt="updateTitle"></strong><small data-lt="updateText"></small></div>
 <button class="lab-primary" data-lt="activate" hidden>Update übernehmen</button></div>
 <div role="alert" data-lt="error" hidden></div>
 <div class="lt-grid"><div>
 <div class="lab-card lt-setup"><label>Ausgangsmodell<select data-lt="model"></select></label>
 <div data-lt="path" class="lt-path"></div>
 <div class="lt-memory" data-lt="memory" hidden><div class="lt-line"><strong data-lt="ram"></strong><button data-lt="reload" hidden>Erneut laden</button></div><div data-lt="vram"></div><small data-lt="swap"></small></div>
<div data-lt="pack" class="lt-pack" hidden></div><div data-lt="facts" class="lt-facts"></div>
 <details><summary>Herkunft und Trainingsdaten</summary><div data-lt="history"></div></details>
 <hr><h3 data-lt="setupTitle">Training einrichten</h3>
 <label>Was soll die KI lernen?<select data-lt="kind"></select></label>
 <label>Modellname<input maxlength="60" data-lt="name" value="Meine Formnaro-KI"></label>
 <div class="lt-options" data-lt="options"><label>Beispiele<select data-lt="count"><option value="400">400 · Kurzlauf</option><option value="1600" selected>1.600</option><option value="4800">4.800</option><option value="10000">10.000</option></select></label>
 <label>Durchgänge<select data-lt="epochs"><option>1</option><option>2</option><option>3</option></select></label></div>
 <details data-lt="custom"><summary data-lt="customTitle">Eigene Beispiele</summary>
 <p>So soll das Modell auf deine Formulierungen reagieren. Nur vollständige Einzelkörper in ganzen Millimetern.</p>
 <label>Dein Satz<input data-lt="example" maxlength="160" placeholder="Montageklotz 88 x 40 x 12"></label>
 <label>Gewünschtes Ergebnis<select data-lt="type"><option value="box">Quader</option><option value="cylinder">Zylinder</option><option value="sphere">Kugel</option><option value="skip">Kein Einzelbefehl</option></select></label>
 <div class="lt-options lt-dims"></div><button data-lt="add">Beispiel speichern</button>
 <div data-lt="own"></div><label>Wiederholungen je Beispiel<select data-lt="repeat"><option value="0">Auslassen</option><option>1</option><option selected>4</option><option>12</option></select></label>
 <label>Weitere Beispiele aus JSON laden<input type="file" accept=".json" data-lt="import"></label>
 <small>Liste aus Objekten mit text, type (box, cylinder, sphere oder skip) und size [X,Y,Z]. Bei skip entfällt size. Maximal 500 Sätze.</small>
 </details>
 <p data-lt="estimate"></p><div class="lt-buttons"><button data-lt="train" class="lab-primary">Training starten</button><button data-lt="test">Nur prüfen</button></div>
 <small>Jedes abgeschlossene Training speichert eine eigene Version. Die Ausgangsgewichte bleiben erhalten. Nur lokal, keine API-Kosten.</small>
 </div>
 <div class="lab-card"><h3>Ausgewähltes Modell ausprobieren</h3>
 <div data-lt="practice" hidden><label>Aufgabe oder Messverfahren auswählen<select data-lt="exercise"></select></label>
 <div data-lt="inspection" hidden>
 <label>Prüfteil<select data-lt="part"></select></label>
 <label data-lt="fileArea" hidden>Lokale STEP-Datei bis 2 MiB<input data-lt="stepFile" type="file" accept=".stp,.step"></label>
 <label class="lt-lock"><input data-lt="lockPart" type="checkbox">Teil für Änderungen sperren</label>
 <p data-lt="surveyHelp">Ein einzelner Körper. Für Bohrungen eine achsparallele Rechteckplatte mit bis zu fünf senkrechten Löchern oder eine stehende Hülse wählen. Links und rechts beziehen sich auf X. Maße in mm.</p>
 <p data-lt="datumHelp" hidden>Gedrehte Rechteckplatte mit bis zu vier geraden Durchgängen durch die Breitseiten. Oben ist die Breitseite, deren Normale nach oben zeigt. Bei senkrechten Platten entscheidet zuerst die Y-Richtung, dann X. X folgt der langen Kante, links und rechts beziehen sich auf die Öffnung oben. Der Winkel zum Lot beträgt bei senkrechten Bohrungen 0°.</p>
 <div class="lt-buttons" data-lt="prompts"></div><div class="lt-buttons" data-lt="datumPrompts" hidden></div>
 <small>Nur Vorschau auf einer Kopie. Kein Schreiben ins Projekt oder in die Datei. Die KI sieht erst den Auftrag, dann bei Bedarf die Messwerte.</small>
 </div>
 <div data-lt="sceneInfo" hidden><p><strong data-lt="sceneText"></strong></p><p>Auftrag frei anpassen. Nur diese Übungskopie wird geprüft. Bewegungen und Projektzustände werden simuliert. Kein Zugriff auf das geöffnete Modell.</p></div></div>
 <div data-lt="drillHelp" hidden><p>Die Wortwahl bestimmt das Modul. Maße und Befehl erzeugt die KI. Bitte die Vorschläge prüfen.</p>
 <p data-lt="bores">Bohrungen gehen mittig von oben in einen 100 × 80 × 30 mm großen Prüfblock. Tiefe 0 bedeutet durchgehend.</p>
 <p data-lt="sleeveHelp">Offene Distanzhülse · außen Ø12–60, innen ab Ø4, mindestens 1 mm Wand, Länge 5–80 mm. Ganze Millimeter. Innenmaß oder radiale Wandstärke angeben. Geprüft wird ein separater Körper.</p>
 <div data-lt="xyHelp"><p>Freie Bohrpositionen · Platte 80 × 60 × 10 mm. X nach rechts, Y nach oben ab der linken unteren Ecke der Oberseite. Ø 2–12 mm, durchgehend oder 1–9 mm tief. Ganze Millimeter und mindestens 1 mm Abstand zum Rand und zu anderen Bohrungen.</p>
 <svg viewBox="0 0 280 195" style="width:100%;max-height:215px" role="img" aria-label="Prüfplatte mit vier Durchgangsbohrungen und Koordinaten"><rect x="30" y="12" width="220" height="165" fill="#29495e" stroke="#92bbcd"/>
 <g stroke="#62e2ce" fill="#10212e" stroke-width="2"><circle cx="74" cy="135.75" r="6.875"/><circle cx="206" cy="135.75" r="9.35"/><circle cx="74" cy="53.25" r="11.6875"/><circle cx="206" cy="53.25" r="8.25" stroke="#f8be66"/></g>
 <g fill="#e1f4fc" font-size="10" text-anchor="middle"><text x="74" y="31">M10 · Ø8,5</text><text x="206" y="31" fill="#f8be66">Ø6 · frei lassen</text><text x="74" y="80">X16 Y45</text><text x="206" y="80">X64 Y45</text><text x="74" y="115">M6 · Ø5</text><text x="206" y="115">M8 · Ø6,8</text><text x="74" y="161">X16 Y15</text><text x="206" y="161">X64 Y15</text></g><g fill="currentColor" font-size="10"><text x="12" y="186">0</text><text x="13" y="22">Y</text><text x="253" y="185">X</text></g></svg>
 <p>Für Gewinde im bestehenden Loch „Kernloch“ und die Position nennen. Durchgehend, rechts oder links. Die Lochgrößen gelten für diese Prüfplatte.</p></div>
 <p data-lt="tapHelp">Gewinde schneiden · Nenne Platte (10 mm) oder Block (12 mm) und ein Gewinde M4, M5, M6, M8, M10 oder M12. Mittig von oben, durchgehend oder ab 4 mm Tiefe in ganzen Millimetern mit mindestens 1 mm Restboden. Das Labor prüft den Vorschlag an einer Kopie mit vorhandener Bohrung.</p>
 <p data-lt="threadHelp">Gewindestab oder Rundmutter mit Innengewinde, rechts oder links. M4, M5, M6, M8, M10, M12 oder M16, Länge oder Höhe 4–24 mm in ganzen Millimetern. Bitte die Steigung mitprüfen. Die Rundmutter hat den doppelten Nenndurchmesser.</p>
 <div class="lt-buttons"><button data-lt="tryCore">Quader</button><button data-lt="trySleeve">Distanzhülse</button><button data-lt="tryWall">Sleeve · wall</button><button data-lt="tryThrough">Durchgang</button><button data-lt="tryBlind">Sackloch</button><button data-lt="tryThread">Außengewinde</button><button data-lt="tryNut">Rundmutter</button><button data-lt="tryTap">Platte schneiden</button><button data-lt="tryTapBlind">Block schneiden</button><button data-lt="tryXY">Bohrposition</button><button data-lt="tryPilot">Kernloch</button><button data-lt="tryGap">Tiefe fehlt</button><button data-lt="trySize">Ø fehlt</button><button data-lt="tryMulti">Mehrere Angaben fehlen</button><button data-lt="tryEnglish">English dialogue</button></div></div><label>Einzelauftrag<input data-lt="question" maxlength="160" value="Quader 82 x 41 x 13 mm"></label><button data-lt="ask">Antwort erzeugen</button><pre data-lt="answer" aria-live="polite"></pre><div data-lt="inspectionPlot" class="lt-plot" hidden></div>
<div data-lt="replyArea" class="lt-reply" hidden><small data-lt="turns"></small><small data-lt="openFields"></small><small data-lt="multiHelp" hidden></small><label>Deine Antwort<input data-lt="replyValue" maxlength="160" autocomplete="off"></label><small data-lt="replyError" role="alert" hidden></small>
<div class="lt-buttons"><button data-lt="replyGo">Ergänzen und prüfen</button><button data-lt="cancelReply">Abbrechen</button></div><small data-lt="replyNote">Erst nach der letzten Antwort prüft das Labor den ergänzten Auftrag. Du siehst ihn oben im Feld „Einzelauftrag“.</small></div>
<p data-lt="conflictHint" hidden>Ändere den Widerspruch direkt im Einzelauftrag und wähle „Antwort erzeugen“.</p><small>Modellantwort im Labor. Gewindeschnitte werden an Laborkopien geprüft. Keine Änderung an deinem Projekt.</small></div>
 </div><div>
 <div class="lab-card lt-live"><div class="lt-line"><h3 data-lt="phase" role="status">Bereit</h3><button data-lt="stop" hidden>Lauf abbrechen</button></div>
 <div class="lt-numbers" data-lt="timing"></div>
 <div data-lt="tracks"></div><p data-lt="latest"></p><small data-lt="device"></small>
 <details data-lt="lossbox"><summary>Trainingsfehler im Verlauf</summary><canvas width="820" height="85" data-lt="curve"></canvas><small data-lt="loss"></small></details>
 </div>
 <div class="lab-card">
 <div class="lt-line"><h3>Prüfergebnis</h3><select aria-label="Prüflauf" data-lt="run"></select></div>
 <div data-lt="scores"></div><div data-lt="checklist" hidden>
 <div class="lt-line"><strong>Einzelergebnisse</strong><select aria-label="Filter" data-lt="filter"><option value="all">Alle Aufgaben</option><option value="error">Nur Fehler</option><option value="worse">Verschlechtert</option><option value="better">Verbessert</option><option value="pairs">Aufgabenpaare</option></select></div>
 <div data-lt="answers" class="lt-scroll"></div></div></div>
 <div class="lab-card"><h3>Aufgaben und nächste Lernziele</h3><p>Der Grundkörper-Test verwendet ganze Millimeter. Fachmodule ergänzen Bohrungen, Gewinde und Rückfragen. Alle Schnitte bleiben auf die vorgesehenen Laborteile beschränkt.</p>
 <details><summary>80 Prüfaufgaben · 48 Grundlagen und 16 Paare</summary><div class="lt-scroll" data-lt="catalog"></div></details>
 <details><summary>Lernplan · Vom Einzelbefehl zum Bauteil</summary>
 <p>1. Einen bisherigen Stand und eine neue Fähigkeit auswählen. Die Prüftexte und gültigen Zielkombinationen bei Gewindeschnitten bleiben vom Training getrennt.</p>
 <p>2. Automatisch vorprüfen, den neuen Adapter trainieren, erneut laden und dieselben Aufträge vergleichen. Bei Gewindeschnitten folgen weitere Sprachtests.</p>
 <p>3. Erst prüfen, ob alte Treffer verloren gehen. Dann die neue Fähigkeit getrennt nach gültigen Aufträgen, Grenzfällen und bestätigten Geometrien beurteilen.</p>
 <p>4. Fehler einzeln ausprobieren. Falsche Zuordnung, fehlende Maße und fehlerhafte Geometrien brauchen unterschiedliche Korrekturen. Neue Übungen in einer eigenen Version trainieren.</p>
 <p>5. Freie Positionen und Kernlöcher sind auf einer Prüfplatte verfügbar. Als Nächstes folgen ausgewählte Flächen und mehrere Bearbeitungen. Vor Projektänderungen Vorschau, Sperren und Rückgängig prüfen.</p></details>
 <details><summary>24 geplante Aufgaben · noch ohne Wertung</summary><div class="lt-scroll" data-lt="roadmap"></div></details>
 <small>Bekannte Entwicklungsaufgaben. Nicht als unabhängige Abschlussprüfung oder Freigabe für echte Konstruktionen verwenden.</small>
 </div></div></div>`;
  const $ = (key) => pane.querySelector('[data-lt="' + key + '"]');
  let state = { records: [] },
    own = [],
    snapshot = '',
    details = null,
    disposed = false,
    lastJob = '',
    request = 0,
    inFlight = false,
    locked = false;
  const models = () => state.records.filter(learns);
  const model = (id) => models().find((r) => r.id === id);
  const shortName = {
    through: 'Durchgang',
    blind: 'Sackloch',
    thread: 'Gewinde',
    tap: 'Gewindeschnitt',
    xy: 'Bohrpositionen',
    sleeve: 'Hülsen',
    workshop: 'Übungen',
    survey: 'Bauteilprüfung',
    datum: 'Plattenbezug',
    clarify: 'Rückfragen',
    dialog: 'Dialoge',
    reply: 'Antworten',
    clarifyEn: 'Rückfragen EN',
    dialogEn: 'Dialog EN',
    replyEn: 'Antworten EN',
  };
  function moduleTitle(r, short = false) {
    const name = short ? shortName[r.add] : specialties[r.add];
    if (!r.replace) return name;
    let v = 1;
    const visited = new Set([r.id]);
    for (let p = model(r.parent); p && !visited.has(p.id); p = model(p.parent)) {
      visited.add(p.id);
      if (p.add === r.add) v++;
    }
    return name + ' V' + v;
  }
  function compactName(r) {
    if (
      !r.add ||
      r.add.endsWith('En') ||
      r.add === 'sleeve' ||
      r.add === 'workshop' ||
      r.add === 'survey' ||
      r.add === 'datum'
    )
      return r.name;
    const baseName = model(r.modules.core)?.name.split(' · ')[0] || 'Grundkörper';
    return (
      baseName +
      ' + ' +
      [r.add, ...Object.keys(r.modules.active).filter((k) => k !== r.add)]
        .map((k) => (k === r.add ? moduleTitle(r, true) : shortName[k]))
        .join(' + ') +
      (!r.replace && r.stats.epochs > 1 ? ' · ' + r.stats.epochs + '×' : '')
    );
  }
  const selected = () => $('model').value || 'base';
  const label = (id) => (model(id) ? compactName(model(id)) : 'Qwen3-0.6B');
  const problem = (error) => {
    $('replyError').hidden = !error;
    $('replyError').textContent = error?.message || '';
    $('error').hidden = !error;
    $('error').textContent = error?.message || '';
  };
  const act = (fn) => async () => {
    if (locked) return;
    locked = true;
    problem();
    try {
      await fn();
    } catch (e) {
      problem(e);
    } finally {
      locked = false;
    }
  };
  const row = (title, value) => {
    const item = el('div');
    item.append(el('small', title), el('strong', value));
    return item;
  };
  const fold = (title, desc) => {
    const item = el('details');
    item.append(el('summary', title), el('p', desc));
    return item;
  };
  for (const [i, [text, c]] of [
    ...cases,
    ...pairs.flatMap(([, a, x, b, y]) => [
      [a, x],
      [b, y],
    ]),
  ].entries()) {
    $('catalog').append(
      fold(
        (i < 48 ? 'G' + (i + 1) : pairs[Math.floor((i - 48) / 2)][0] + ' ' + (i % 2 ? 'B' : 'A')) + ' · ' + text,
        body(c),
      ),
    );
  }
  for (const [group, title, scene, text, check] of roadmap)
    $('roadmap').append(fold(group + ' · ' + title, scene + '  „' + text + '“  → ' + check));
  function history() {
    const chain = [];
    let current = model(selected());
    while (current && !chain.includes(current)) {
      if (!current.bundled) chain.unshift(current);
      current = model(current.parent);
    }
    const sum = (key) => chain.reduce((s, r) => s + (r.stats[key] || 0), 0);
    $('path').textContent = [
      'Qwen3-0.6B',
      ...(state.portable && model(selected()) && (model(selected()).bundled || model(chain[0]?.parent)?.bundled)
        ? ['Formnaro 14e']
        : []),
      ...chain.map((r) => (r.add ? moduleTitle(r) : r.name)),
    ].join(' → ');
    $('facts').replaceChildren(
      row('Trainingsläufe im Verlauf', chain.length),
      row('Beispiele inkl. Wiederholungen', number(sum('seen'))),
      row('Reine Trainingszeit', duration(sum('seconds'))),
      row('Lernschritte', number(sum('steps'))),
    );
    const runs = state.records.filter((r) => !r.bundled && (learns(r) ? r.id : r.parent) === selected());
    const preChecks = state.records.filter((r) => learns(r) && r.parent === selected() && r.before);
    const checked =
      runs.reduce((n, r) => n + taskCount(r, 'after'), 0) + preChecks.reduce((n, r) => n + taskCount(r, 'before'), 0);
    $('facts').append(
      row('Prüfläufe für diese Version', runs.length + preChecks.length),
      row('Aufgaben inkl. Vorprüfungen', number(checked)),
    );
    const bytes = models().reduce((n, r) => n + (r.bytes || 0), 0);
    $('facts').append(
      row('Einzelner Adapter', selected() === 'base' ? '–' : number((model(selected())?.bytes || 0) / 1e6) + ' MB'),
      row('Alle gespeicherten Adapter (' + models().length + ')', number(bytes / 1e6) + ' MB'),
    );
    $('history').replaceChildren(
      el(
        'p',
        'Das gemeinsame Basismodell belegt ' +
          number(state.baseBytes / 1e6) +
          ' MB. Bei gleicher LoRA-Einstellung bleibt der einzelne Adapter gleich groß. Jede gespeicherte Version belegt zusätzlich Platz. Die Angaben umfassen nur die Gewichte. Die Trainingssumme enthält auch inzwischen ersetzte Versionen.',
      ),
      el(
        'p',
        'Qwen3-0.6B · 596.049.920 Parameter · ' +
          'Automatisch · CUDA / BF16 oder CPU / FP32' +
          (state.portable ? '. Optionaler CUDA-Download unter „Lokale KI“ bei geeigneter NVIDIA-Grafikkarte' : '') +
          '. Vortraining und mitgelieferte Modelle sind in den Trainingszählern nicht enthalten.',
      ),
    );
    for (const r of chain) {
      const s = r.stats;
      $('history').append(
        el('strong', r.name + ' · ' + date(r.end)),
        el(
          'p',
          number(s.unique) +
            ' verschiedene Sätze · ' +
            s.epochs +
            ' Durchgänge · ' +
            number(s.seen) +
            ' verarbeitet · ' +
            r.own +
            ' eigene × ' +
            r.repeat +
            ' pro Durchgang · ' +
            duration(s.seconds) +
            ' · ' +
            number(s.tokens) +
            ' Tokens · ' +
            number(s.trainable) +
            ' gelernte Gewichte · ' +
            number(r.bytes / 1e6) +
            ' MB · ' +
            s.gpu +
            ' · ' +
            number(s.peakMiB) +
            ' MiB Spitze · ' +
            r.id.slice(0, 8),
        ),
        el(
          'p',
          'Treffer vorher → nachher   ' +
            r.before.correct +
            ' → ' +
            r.after.correct +
            ' von ' +
            r.after.total +
            ' · ' +
            (r.add ? specialties[r.add] : r.version ? 'Prüfplan 1' : 'Erstversuch · 48 Aufgaben'),
        ),
      );
    }
    $('history').append(
      el(
        'small',
        'Weitertraining übernimmt die Gewichte. Ein neues Fachmodul startet separat mit dem Basismodell. Nur die aktiven Module werden für die ausgewählte Kombination benötigt.',
      ),
    );
  }
  function moduleSettings() {
    const m = model(selected()),
      bundle = m?.modules;
    const active = bundle?.active || {};
    const core = bundle ? model(bundle.core) : m;
    const opts = [];
    if (!bundle) opts.push(new Option('Grundkörper weitertrainieren', ''));
    if (core)
      for (const [id, title] of Object.entries(specialties)) {
        if (id.endsWith('En') || id === 'workshop' || id === 'survey' || id === 'datum') continue;
        if (id === 'reply' && !active.dialog) continue;
        if (id === 'dialog' && !['clarify', 'xy', 'through', 'blind'].every((key) => active[key])) continue;
        if (!active[id]) opts.push(new Option('+ ' + title, id));
      }
    const full = !opts.length;
    if (full) opts.push(new Option('Kombination prüfen', ''));
    for (const id of Object.keys(active))
      if (!id.endsWith('En') && id !== 'workshop' && id !== 'survey' && id !== 'datum')
        opts.push(new Option(specialties[id] + ' neu trainieren', id));
    $('kind').replaceChildren(...opts);
    $('kind').parentElement.hidden = !opts.length;
    $('pack').replaceChildren();
    if (core) {
      const ids = [core.id, ...Object.values(active)];
      const total = ids.reduce((n, id) => n + (model(id)?.bytes || 0), 0);
      $('pack').append(el('strong', 'Aktive Module · ' + number(total / 1e6) + ' MB'));
      for (const id of ids) {
        const part = model(id),
          line = el('div', undefined, 'lt-line');
        line.append(
          el('span', part?.add ? moduleTitle(part) : 'Grundkörper'),
          el('b', part ? number(part.bytes / 1e6) + ' MB' : 'Fehlt'),
        );
        $('pack').append(line);
      }
    }
    $('pack').hidden = !core;
    $('pack').title = 'Basismodell und gespeicherte Vorversionen sind in dieser Summe nicht enthalten.';
    $('practice').hidden = !active.workshop && !active.survey;
    if (active.survey && !surveyOption.parentNode) $('exercise').insertBefore(surveyOption, $('exercise').children[1]);
    if (!active.survey) surveyOption.remove();
    if (active.datum && !datumOption.parentNode) $('exercise').insertBefore(datumOption, $('exercise').children[1]);
    if (!active.datum) datumOption.remove();
    $('drillHelp').hidden = !bundle || !!$('exercise').value;
    $('tryMulti').hidden = !active.dialog;
    $('trySleeve').hidden = $('tryWall').hidden = $('sleeveHelp').hidden = !active.sleeve;
    $('tryEnglish').hidden = !active.dialogEn;
    $('multiHelp').hidden = !active.reply;
    $('tryGap').hidden = $('trySize').hidden = !active.clarify;
    $('tryXY').hidden = $('tryPilot').hidden = $('xyHelp').hidden = !active.xy;
    $('tryTap').hidden = $('tryTapBlind').hidden = $('tapHelp').hidden = !active.tap;
    $('tryThrough').hidden = !active.through;
    $('tryBlind').hidden = !active.blind;
    $('bores').hidden = !active.blind && !active.through;
    $('tryThread').hidden = $('tryNut').hidden = $('threadHelp').hidden = !active.thread;
    $('setupTitle').textContent = full ? 'Fachmodule verwalten' : 'Training einrichten';
    $('jump').textContent = !full ? 'Training einrichten ↓' : 'Fachmodule verwalten ↓';

    $('question').value = active.xy
      ? 'Platte X30 Y25, Durchgang Ø6'
      : active.tap
        ? 'Gewindebohrung M8 in die Platte, durchgehend'
        : active.thread
          ? 'Gewindestange M8, 10 mm lang'
          : active.blind
            ? 'Sackloch Ø10 mm, 8 mm tief'
            : active.through
              ? 'Durchgangsbohrung Ø10 mm'
              : 'Quader 82 x 41 x 13 mm';
    estimate();
  }
  let pending = null,
    displayedJob = null,
    replyJob = null;
  function resetReply() {
    pending = null;
    updateControls();
    replyJob = null;
    $('answer').textContent = '';
    $('replyArea').hidden = true;
    $('replyValue').value = '';
    $('conflictHint').hidden = true;
    $('turns').textContent = '';
    $('ask').disabled = !!state.current?.running || !state.ready;
    problem();
  }
  function showStep() {
    updateControls();
    const { questions, index, values } = pending;
    const en = pending.language === 'en';
    const left = questions.length - values.length;
    const { field, question } = questions[index];
    $('answer').textContent =
      questions.length > 1
        ? (pending.multi
            ? en
              ? left + ' of ' + questions.length + ' still needed'
              : 'Noch ' + left + ' von ' + questions.length + ' offen'
            : en
              ? 'Question ' + (index + 1) + ' of ' + questions.length
              : 'Rückfrage ' + (index + 1) + ' von ' + questions.length) +
          ' · ' +
          question
        : question;
    $('turns').textContent = values.length ? (en ? 'Accepted · ' : 'Übernommen · ') + values.join(' · ') : '';
    $('turns').hidden = !values.length;
    const labels = en
      ? { x: 'X', y: 'Y', diameter: 'diameter', depth: 'depth', mode: 'through or depth', thread: 'thread size' }
      : {
          x: 'X',
          y: 'Y',
          diameter: 'Durchmesser',
          depth: 'Tiefe',
          mode: 'Durchgang oder Tiefe',
          thread: 'Gewindegröße',
        };
    $('openFields').hidden = !pending.multi || left < 2;
    $('openFields').textContent =
      (en ? 'Still needed · ' : 'Es fehlen noch ') +
      questions
        .filter((q) => !Object.hasOwn(pending.accepted, q.field))
        .map((q) => labels[q.field])
        .join(', ') +
      '.';
    $('replyValue').value = '';
    $('replyGo').textContent = left === 1 ? 'Ergänzen und prüfen' : pending.multi ? 'Antwort übernehmen' : 'Weiter';
    $('replyValue').placeholder =
      { thread: 'z. B. M8', mode: 'durch oder z. B. 5 mm', x: 'z. B. 32 mm', y: 'z. B. 18 mm' }[field] || 'z. B. 5 mm';
    $('multiHelp').textContent =
      field === 'thread' || questions.some((q) => q.field === 'thread')
        ? 'Mehrere Angaben sind möglich, zum Beispiel „X16, Y45 und M10“. Für Änderungen an früheren Antworten nutze „Korrektur, X16“.'
        : 'Du kannst mehrere Maße auf einmal nennen, auch in anderer Reihenfolge. Zum Beispiel „X47, Y23 und Ø7“. Mit „Korrektur, X42“ kannst du eine frühere Antwort ändern.';
    $('multiHelp').hidden = !pending.multi;
    $('replyValue').parentElement.firstChild.textContent = en ? 'Your reply' : 'Deine Antwort';
    $('cancelReply').textContent = en ? 'Cancel' : 'Abbrechen';
    $('replyNote').textContent = en
      ? 'The lab checks the full request after the last reply. You can see it in the request field above.'
      : 'Erst nach der letzten Antwort prüft das Labor den ergänzten Auftrag. Du siehst ihn oben im Feld „Einzelauftrag“.';
    if (en) {
      $('replyGo').textContent = left === 1 ? 'Submit and check' : 'Continue';
      $('replyValue').placeholder =
        { thread: 'e.g. M8', mode: 'through or e.g. 5 mm', x: 'e.g. 32 mm', y: 'e.g. 18 mm' }[field] || 'e.g. 5 mm';
      $('multiHelp').textContent =
        'You can give several values at once, e.g. ' +
        (questions.some((q) => q.field === 'thread') ? '“X16, Y45 and M10”.' : '“X47, Y23 and diameter 7”.') +
        ' Use “Correction, X42” to change a previous reply.';
    }
    $('replyArea').hidden = false;
    $('ask').disabled = true;
    $('replyValue').focus();
  }
  $('trySleeve').onclick = () => {
    $('question').value = 'Hülse Außen-Ø 30, Innen-Ø 18, Länge 40';
  };
  $('tryWall').onclick = () => {
    $('question').value = 'Sleeve length 35, wall thickness 5, outer Ø 28';
  };
  $('tryEnglish').onclick = () => {
    $('question').value = 'Make an off-center blind hole in the plate.';
  };
  $('tryMulti').onclick = () => {
    $('question').value = 'Sackloch auf der Platte, freie Position.';
  };
  $('cancelReply').onclick = () => {
    if (pending) $('question').value = pending.original;
    resetReply();
  };
  $('question').addEventListener('input', resetReply);
  $('tryGap').onclick = () => {
    $('question').value = 'Platte, Sackloch Ø6 bei X37 Y24';
  };
  $('trySize').onclick = () => {
    $('question').value = 'Platte X30 Y25, Durchgangsbohrung';
  };
  $('tryGap').parentElement.addEventListener('click', (event) => {
    if (event.target.closest('button')) resetReply();
  });
  function acceptReply(input, raw) {
    try {
      const next = advanceReply(pending, input, raw);
      problem();
      $('question').value = next.text;
      if (next.index >= 0) {
        pending = next;
        showStep();
        return;
      }
      resetReply();
      $('ask').click();
    } catch (error) {
      problem(error);
      $('replyValue').focus();
    }
  }
  $('replyGo').onclick = async () => {
    if (
      !pending ||
      locked ||
      state.current?.running ||
      pending.text !== $('question').value ||
      pending.parent !== selected()
    )
      return;
    const input = $('replyValue').value.trim();
    const field = pending.questions[pending.index].field;
    if (!input || !pending.multi || bareReply(input, field)) return acceptReply(input);
    locked = true;
    problem();
    lastJob = String(Date.now());
    try {
      const s = await api({
        action: 'start',
        mode: 'ask',
        parent: selected(),
        text: input,
        reply: true,
        language: pending.language,
      });
      lastJob = s.current.id;
      replyJob = { id: lastJob, input };
      apply(s);
    } catch (e) {
      problem(e);
    } finally {
      locked = false;
    }
  };
  $('replyValue').onkeydown = (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      $('replyGo').click();
    }
  };
  $('tryThrough').onclick = () => {
    $('question').value = 'Bitte ein Durchgangsloch Ø12 mm.';
  };
  $('tryBlind').onclick = () => {
    $('question').value = 'Sackloch Ø10 mm, 8 mm tief';
  };
  $('tryXY').onclick = () => {
    $('question').value = 'Platte X30 Y25, Durchgang Ø6';
  };
  $('tryPilot').onclick = () => {
    $('question').value = 'Kernloch in der Platte bei X64 Y15, M8 rechts';
  };
  $('tryTap').onclick = () => {
    $('question').value = 'Gewindebohrung M8 in die Platte, durchgehend';
  };
  $('tryTapBlind').onclick = () => {
    $('question').value = 'Innengewinde M6 in den Block, 8 mm tief';
  };
  $('tryThread').onclick = () => {
    $('question').value = 'Gewindestange M8, 10 mm lang';
  };
  $('tryNut').onclick = () => {
    $('question').value = 'Rundmutter M6, Höhe 8 mm';
  };
  $('tryCore').onclick = () => {
    $('question').value = 'Quader 82 x 41 x 13 mm';
  };
  $('kind').onchange = estimate;
  function showModules(r, d) {
    const block = el('div', undefined, 'lt-retention'),
      group = r.modules.bodies;
    const m = r.modules;
    const line = (name, v) => {
      const item = el('div', undefined, 'lt-metric');
      const bar = el('progress');
      bar.max = v.after.total;
      bar.value = v.after.correct;
      item.append(el('span', name), bar, el('b', v.before.correct + ' → ' + v.after.correct + ' / ' + v.after.total));
      block.append(item);
    };
    const list = (key, title) => {
      const foldout = el('details'),
        items = el('div', undefined, 'lt-scroll');
      foldout.append(el('summary', title), items);
      d.extra.forEach((v, i) => {
        if (v.group !== key) return;
        const old = d.extraBefore[i],
          part = fold((v.ok ? '✓ ' : '✗ ') + v.text, 'Soll · ' + body(v.expected));
        part.className = v.ok ? 'lt-pass' : 'lt-fail';
        part.append(el('pre', 'Vorher  ' + old.raw), el('pre', 'Nachher  ' + v.raw));
        part.append(
          el('small', 'Zuständig · ' + (specialties[v.route] || (v.route === 'core' ? 'Grundkörper' : 'Unklar'))),
        );
        if (!v.valid) part.append(el('small', 'Ungültige Antwort · als Fehler gewertet'));
        if (['pilot', 'bore'].includes(v.command?.op) && v.geometry)
          part.append(
            el(
              'small',
              v.geometry.valid
                ? 'X' +
                    v.geometry.x +
                    ' Y' +
                    v.geometry.y +
                    (v.geometry.coreDiameter
                      ? ' · Kernloch Ø' + v.geometry.coreDiameter + ' mm · Drehrichtung geprüft'
                      : '') +
                    ' · Nachbarbohrungen erhalten'
                : 'CAD-Prüfung · ' + v.geometry.error,
            ),
          );
        if (v.command?.op === 'tap' && v.geometry?.valid)
          part.append(
            el(
              'small',
              (v.geometry.through ? 'Durchgang frei' : 'Restboden ' + v.geometry.remaining + ' mm') +
                ' · vorhandene Bohrung erhalten',
            ),
          );
        if (['thread', 'tap'].includes(v.command?.op) && v.geometry) {
          const g = v.geometry;
          part.append(
            el(
              'small',
              g.valid
                ? 'Profil und Drehrichtung im CAD bestätigt · Ø ' +
                    [g.major, g.minor].map((n) => n.toLocaleString('de-DE', { maximumFractionDigits: 3 })).join(' / ') +
                    ' mm' +
                    (g.reflected ? ' · Geometrie gespiegelt' : '')
                : 'Gewindeprüfung fehlgeschlagen · ' + g.error,
            ),
          );
        }
        if (v.command?.op === 'sleeve' && v.geometry?.valid)
          part.append(
            el(
              'small',
              'Durchgang und Wand bestätigt · Innen-Ø ' +
                v.geometry.inner +
                ' mm · Volumen ' +
                number(v.geometry.volume) +
                ' mm³',
            ),
          );
        if (v.geometry?.removed != null)
          part.append(
            el(
              'small',
              (v.geometry.valid ? 'Schnitt bestätigt' : 'Schnitt fehlerhaft') +
                ' · ' +
                number(v.geometry.removed) +
                ' mm³ entfernt · ' +
                v.geometry.depth +
                ' mm tief',
            ),
          );
        items.append(part);
      });
      block.append(foldout);
    };
    const previous = [...d.before, ...d.extraBefore];
    const current = [...d.rows, ...d.extra];
    const count = (rows) => ({ total: rows.length, correct: rows.filter((v) => v.ok).length });
    block.append(
      el('h3', (d.transfer ? 'Laboraufgaben · ' : 'Alle Aufgaben · ') + current.length),
      el(
        'small',
        r.add
          ? r.replace
            ? 'Bisherige → neue Modulversion'
            : 'Bisheriger Stand → mit neuem Modul'
          : r.inheritModules
            ? 'Bisheriges Paket → mit nachtrainierten Grundkörpern'
            : 'Grundkörper allein → mit allen Modulen',
      ),
    );
    line('Richtig', { before: count(previous), after: count(current) });
    if (d.reply) {
      const rows = d.reply,
        view = el('details'),
        list = el('div', undefined, 'lt-scroll');
      block.append(
        el('h3', 'Kombinierte Antworten · ' + rows.length + ' Fälle'),
        el('div', rows.filter((v) => v.ok).length + ' von ' + rows.length + ' Modellantworten korrekt'),
        el(
          'small',
          'Direkte Modellausgabe vor der Prüfung. Die KI soll nur genannte Werte übernehmen und bei Widersprüchen stoppen.',
        ),
      );
      if (d.previousReply) {
        line('Identische Aufgaben', { before: count(d.previousReply), after: count(rows) });
        const lost = rows.filter((v, i) => !v.ok && d.previousReply[i].ok).length;
        const gained = rows.filter((v, i) => v.ok && !d.previousReply[i].ok).length;
        block.append(el('small', gained + ' neu gelöst · ' + lost + ' Treffer verloren'));
      }
      view.append(el('summary', 'Angaben vergleichen'), list);
      for (const [i, row] of rows.entries()) {
        const item = fold(
          (row.ok ? '✓ ' : '✗ ') + row.text,
          'Soll · ' + (row.expected ? JSON.stringify(row.expected) : 'keine Übernahme'),
        );
        if (d.previousReply) item.append(el('pre', 'Vorher  ' + d.previousReply[i].raw));
        item.append(el('pre', 'Jetzt  ' + row.raw));
        list.append(item);
      }
      block.append(view);
    }
    if (d.dialog) {
      const rows = d.dialog,
        view = el('details'),
        list = el('div', undefined, 'lt-scroll');
      block.append(
        el('h3', 'Mehrere Rückfragen · ' + rows.length + ' Fälle'),
        el('div', rows.filter((v) => v.ok).length + ' von ' + rows.length + ' Feldlisten korrekt'),
        el('small', 'Das Modul bestimmt die fehlenden Angaben. Das Labor prüft die Liste und fragt einzeln nach.'),
      );
      view.append(el('summary', 'Modellantworten vergleichen'), list);
      const labels = {
        diameter: 'Durchmesser',
        depth: 'Tiefe',
        mode: 'Durchgang oder Tiefe',
        thread: 'Gewindegröße',
        x: 'X',
        y: 'Y',
      };
      for (const v of rows) {
        const item = fold(
          (v.ok ? '✓ ' : '✗ ') + v.text,
          'Soll · ' + (v.expected.map((k) => labels[k]).join(', ') || 'keine Rückfrage'),
        );
        item.append(el('pre', v.raw));
        list.append(item);
      }
      block.append(view);
    }
    if (d.clarification) {
      const { before, after } = d.clarification;
      block.append(
        el('h3', 'Gezielte Rückfragen · ' + after.length + ' Einzelversuche'),
        el(
          'small',
          'Das Modul wählt die fehlende Angabe. Hier zählt die direkte Modellausgabe vor der Eingabeprüfung. Ohne Rückfragemodul bleibt die Frage aus.',
        ),
      );
      const labels = {
        depth: 'Tiefe',
        diameter: 'Durchmesser',
        mode: 'Durchgang oder Tiefe',
        x: 'X-Position',
        y: 'Y-Position',
        thread: 'Gewindegröße',
        conflict: 'Widerspruch',
      };
      for (const [key, title] of [
        ['required', 'Passende Frage'],
        ['none', 'Keine Frage nötig'],
      ]) {
        const take = (v) => (key === 'required' ? !!v.expected : !v.expected);
        line(title, { before: count(before.filter(take)), after: count(after.filter(take)) });
      }
      const view = el('details'),
        items = el('div', undefined, 'lt-scroll');
      view.append(el('summary', 'Alle Rückfragen und ausgelassenen Angaben'), items);
      after.forEach((v) => {
        const item = fold((v.ok ? '✓ ' : '✗ ') + v.text, 'Soll · ' + (labels[v.expected] || 'Keine Rückfrage'));
        item.className = v.ok ? 'lt-pass' : 'lt-fail';
        item.append(el('pre', v.question || (v.valid ? 'Keine Rückfrage' : 'Ungültige Ausgabe')));
        items.append(item);
      });
      block.append(view);
    }
    if (d.language) {
      const { before, after } = d.language;
      block.append(
        el('h3', 'Freie Sprache · ' + after.length + ' Einzelaufträge'),
        el(
          'small',
          'Vorher → nachher mit dem Positionsmodul. Separat geprüft, ohne die Antworten beim Training vorzugeben. Bei fehlenden oder widersprüchlichen Angaben soll die KI keinen Befehl ausgeben.',
        ),
      );
      for (const [key, title] of [
        ['free', 'Frei formuliert'],
        ['stop', 'Unvollständig oder unklar'],
        ['repeat', 'Wiederholung'],
      ]) {
        const old = before.filter((v) => v.group === key);
        const now = after.filter((v) => v.group === key);
        line(title, { before: count(old), after: count(now) });
      }
      const view = el('details'),
        items = el('div', undefined, 'lt-scroll');
      const gained = after.filter((v, i) => v.ok && !before[i].ok).length;
      const lost = after.filter((v, i) => !v.ok && before[i].ok).length;
      view.append(el('summary', gained + ' neu gelöst · ' + lost + ' Treffer verloren · Einzelheiten'), items);
      after.forEach((v, i) => {
        const item = fold((v.ok ? '✓ ' : '✗ ') + v.text, 'Soll · ' + body(v.expected));
        item.className = v.ok ? 'lt-pass' : 'lt-fail';
        item.append(el('pre', 'Vorher  ' + before[i].raw), el('pre', 'Jetzt  ' + v.raw));
        if (!v.valid) item.append(el('small', 'Vorschlag abgewiesen, als Fehler gewertet'));
        items.append(item);
      });
      block.append(view);
    }
    if (d.review) {
      const { old, total, correct, problems } = d.review;
      block.append(
        el('h3', 'Was ist erhalten geblieben?'),
        el(
          'small',
          'Vergleich mit dem Stand vor dem Anbau von „' +
            specialties[r.add] +
            '“, einschließlich der zusätzlichen Sprachtests.',
        ),
        el(
          'div',
          old.same + ' von ' + old.total + ' alten Antworten identisch · ' + old.lost + ' Treffer verloren',
          'lt-change',
        ),
        el(
          'small',
          old.correct +
            ' richtig · ' +
            old.gained +
            ' neu gelöst · ' +
            old.rerouted +
            ' einem anderen Modul zugeordnet',
        ),
        ...(total ? [el('h3', specialties[r.add] + ' · ' + correct + ' von ' + total + ' richtig')] : []),
      );
      if (d.focus) {
        const { mix, errors } = d.focus;
        block.append(
          el(
            'small',
            'Übungen · ' + mix.through + ' Durchgänge, ' + mix.blind + ' Sacklöcher, ' + mix.reject + ' Grenzfälle',
          ),
          el(
            'small',
            'Fehler in den 24 Laboraufgaben · ' +
              errors.through +
              ' Durchgänge, ' +
              errors.blind +
              ' Sacklöcher, ' +
              errors.reject +
              ' Grenzfälle. Ein neuer Versuch passt die Mischung an.',
          ),
        );
      }
      if (problems.length) {
        const audit = el('details'),
          items = el('div', undefined, 'lt-scroll');
        audit.append(el('summary', 'Geänderte alte Antworten und neue Fehler · ' + problems.length), items);
        for (const v of problems) {
          const f = fold(v.note, v.text);
          f.append(el('pre', 'Vorher  ' + v.before), el('pre', 'Jetzt  ' + v.after));
          items.append(f);
        }
        block.append(audit);
      }
    } else if (r.add) {
      const prior = current.map((v, i) => [previous[i], v]).filter(([, v]) => v.group !== r.add);
      const same = prior.filter(([p, v]) => p.raw === v.raw).length;
      const lost = prior.filter(([p, v]) => p.ok && !v.ok).length;
      block.append(
        el(
          'small',
          'Andere Aufgaben als „' +
            specialties[r.add] +
            '“ · ' +
            same +
            ' von ' +
            prior.length +
            ' Antworten identisch · ' +
            lost +
            ' Treffer verloren',
        ),
      );
    }
    block.append(
      el('h3', 'Grundkörper im Vergleich'),
      el(
        'div',
        group.identical + ' von ' + group.after.total + ' Antworten identisch · ' + group.lost + ' Treffer verloren',
        'lt-change',
      ),
    );
    line('Feste Aufträge', m.fixed);
    line('Freie Formulierungen', m.free);
    block.append(
      el(
        'small',
        group.confirmed +
          ' richtige Körper im CAD-Kern bestätigt. ' +
          group.routed +
          ' Aufträge beim Grundkörper-Modul.',
      ),
    );
    list('free', '48 freie Aufträge ansehen');
    for (const [key, v] of Object.entries(m.items)) {
      block.append(el('h3', specialties[key] + (key === r.add ? (r.replace ? ' · neue Version' : ' · neu') : '')));
      line('Gesamt', v);
      block.append(
        el(
          'small',
          v.confirmed +
            ' / ' +
            v.after.positive +
            (key === 'thread' ? ' Gewinde im CAD bestätigt · ' : ' Schnitte bestätigt · ') +
            v.after.skipped +
            ' / ' +
            (v.after.total - v.after.positive) +
            ' richtig zurückgehalten · ' +
            v.lost +
            ' Treffer verloren',
        ),
      );
      list(
        key,
        (key === 'sleeve'
          ? 'Hülsentests'
          : key === 'xy'
            ? 'Positionen und Kernlöcher'
            : key === 'tap'
              ? 'Gewindeschnitte'
              : key === 'thread'
                ? 'Gewindetests'
                : 'Bohrtests') +
          ' ansehen · ' +
          v.identical +
          ' von ' +
          v.after.total +
          ' Antworten identisch',
      );
    }
    if (d.survey) {
      block.append(el('h3', 'Neue Bauteile · separate Prüfung'), el('p', d.survey.text));
    }
    if (d.workshop) {
      const v = d.workshop;
      block.append(
        el('h3', 'Szenenübungen DE/EN · separate Prüfung'),
        el(
          'p',
          v.plan +
            ' im Lernplan und ' +
            v.held +
            ' mit neuer Formulierung richtig. ' +
            v.unchanged +
            ' frühere Antworten unverändert.',
        ),
        el(
          'small',
          'Gespeicherte Einzelprüfung dieses Modells. Die Szenen sind im Lernplan unter „Ausgewähltes Modell ausprobieren“ verfügbar. „Nur prüfen“ verwendet die bisherigen Aufgaben.',
        ),
      );
    }
    if (d.english) {
      block.append(
        el('h3', 'Englische Gespräche'),
        el('small', 'Neue Prüfaufgaben · direkte Modellantworten vor und nach dem Training'),
      );
      for (const row of d.english.scores)
        block.append(el('p', specialties[row.key] + ' · ' + row.before + ' → ' + row.after + ' von ' + row.total));
      if (d.english.flows)
        block.append(
          el(
            'small',
            d.english.flows.ok +
              ' von ' +
              d.english.flows.total +
              ' Gesprächen bis zum richtigen CAD-Ergebnis geprüft.',
          ),
        );
    }
    if (d.transfer) {
      const { before, after } = d.transfer;
      block.append(
        el('h3', 'Zusätzliche Sprachtests · ' + after.length),
        el('small', 'Ohne Geometrieprüfung. Die Antworten sind getrennt von den Laboraufgaben gewertet.'),
      );
      for (const key of Object.keys(m.items)) {
        const old = before.filter((v) => v.group === key),
          now = after.filter((v) => v.group === key);
        if (!now.length) continue;
        line(shortName[key], { before: count(old), after: count(now) });
        const changes = now.filter((v, i) => v.raw !== old[i].raw).length,
          lost = now.filter((v, i) => !v.ok && old[i].ok).length;
        const view = el('details');
        view.append(el('summary', changes + ' Antworten verändert · ' + lost + ' Treffer verloren'));
        const box = el('div', undefined, 'lt-scroll');
        now.forEach((v, i) => {
          const item = fold((v.ok ? '✓ ' : '✗ ') + v.text, 'Soll · ' + body(v.expected));
          item.className = v.ok ? 'lt-pass' : 'lt-fail';
          item.append(el('pre', 'Vorher  ' + old[i].raw), el('pre', 'Nachher  ' + v.raw));
          box.append(item);
        });
        view.append(box);
        block.append(view);
      }
    }
    block.append(el('hr'));
    $('scores').prepend(block);
  }

  function estimate() {
    const adding = $('kind').value,
      active = model(selected())?.modules?.active,
      redo = !!active?.[adding],
      empty = !!active && !adding;
    const quick = $('count').querySelector('[value="4"]');
    if (quick) {
      quick.disabled = !!adding;
      if (adding && $('count').value === '4') $('count').value = '400';
    }
    $('train').hidden = empty;
    $('options').hidden = empty;
    $('custom').hidden = !!adding || empty;
    $('name').parentElement.hidden = !!adding || empty;
    $('train').textContent = redo ? 'Neue Modulversion trainieren' : adding ? 'Modul hinzufügen' : 'Training starten';
    if (empty) {
      $('estimate').textContent =
        '„Nur prüfen“ vergleicht den Grundkörper-Adapter mit der Kombination aller Module. Zum Überarbeiten eines einzelnen Moduls die Lernaufgabe oben auswählen. Die bisherige Kombination bleibt gespeichert.';
      return;
    }
    const n =
      (Number($('count').value) + (adding ? 0 : own.length * Number($('repeat').value))) * Number($('epochs').value);
    if ($('count').value === '4') {
      $('estimate').textContent =
        n +
        ' Beispiele · Probelauf mit vier getrennten Kontrollen vorher und nachher. Für eine belastbare Bewertung einen größeren Lauf wählen. Die Ausgangsversion bleibt erhalten.';
      return;
    }
    const recent = models()
      .filter((r) => !r.bundled)
      .at(-1)?.stats;
    $('estimate').textContent =
      number(n) +
      ' Beispiele insgesamt · ' +
      (recent
        ? 'ca. ' + duration((n * recent.seconds) / recent.seen) + ' Training anhand des letzten Laufs'
        : 'Dauer nach den ersten Schritten sichtbar') +
      (adding
        ? ' · Eigenes Modul mit etwa 18,4 MB. Bisherige Gewichte bleiben erhalten. Geprüft werden 80 feste Aufgaben, 48 weitere Körper und 24 Fälle je Fachmodul.' +
          (adding === 'sleeve'
            ? ' Zweisprachige Distanzhülsen mit Innenmaß oder radialer Wandstärke. Prüfung von Außenmaßen, Volumen, Wand und Durchgang.'
            : adding === 'reply'
              ? redo
                ? ' Das bestehende Antwortmodul lernt mit kurzen Maßgruppen, Korrekturen und mehrdeutigen Angaben weiter. Ein Viertel der Beispiele wiederholt die allgemeine Mischung. 48 Kontrollaufgaben.'
                : ' Das Antwortmodul lernt, mehrere Maße in einem Satz zuzuordnen. 48 Einzelversuche mit vollständigen, teilweisen und widersprüchlichen Antworten.'
              : adding === 'dialog'
                ? ' Das Dialogmodul lernt, zwei bis vier fehlende Angaben gemeinsam zu erkennen. 32 Einzelversuche prüfen die vollständige Liste.'
                : adding === 'clarify'
                  ? ' Das Rückfragemodul lernt, fehlende Maße und Widersprüche bei Bohrungen und Kernlöchern zu erkennen. 48 Einzelversuche prüfen die passende Frage.'
                  : adding === 'xy'
                    ? redo
                      ? Number($('count').value) === 400
                        ? ' Kurze Korrekturrunde für das ausgewählte Positionsmodul. Sie wiederholt knappe und frei formulierte Bohrungen, Kernlöcher und unklare Aufträge. Zusätzlich 44 Einzelaufträge je Stand.'
                        : ' Das bestehende Positionsmodul lernt mit 30 % bisherigen Aufgabentypen und 70 % freieren oder unvollständigen Aufträgen weiter. Zusätzlich 44 Einzelaufträge je Stand.'
                      : ' Bohrungen nach X und Y sowie Gewinde in vorhandenen Kernlöchern auf einer separaten Prüfplatte.'
                    : adding === 'tap'
                      ? ' Innengewinde in vorhandene Laborteile. Zusätzlich getrennte Sprachtests vor und nach dem Training. Die CAD-Prüfung dauert mehrere Minuten.'
                      : adding === 'thread'
                        ? ' Metrische Gewindestangen und Rundmuttern, ein Gang, rechts oder links. Die CAD-Prüfung kann mehrere Minuten dauern.'
                        : ' Ganze Millimeter, Ø 2 bis 24 mm, Sacklochtiefe 1 bis 29 mm.')
        : ' · dazu kommen Laden und je 80 feste und 32 neue Prüfaufgaben vor und nach dem Training. Häufige Fehler des Ausgangsmodells bekommen mehr Übungspaare.');
  }
  function dimensions() {
    const labels = { box: ['X', 'Y', 'Z'], sphere: ['Ø'], cylinder: ['Ø', 'Höhe'], skip: [] }[$('type').value];
    const dims = pane.querySelector('.lt-dims');
    dims.replaceChildren();
    for (const name of labels) {
      const l = el('label', name + ' mm'),
        input = el('input');
      input.type = 'number';
      input.min = 1;
      input.max = 1000;
      l.append(input);
      dims.append(l);
    }
  }
  dimensions();
  $('type').onchange = dimensions;
  function showOwn() {
    $('customTitle').textContent = 'Eigene Beispiele (' + own.length + ')';
    $('own').replaceChildren();
    for (const [index, r] of own.entries()) {
      const line = el('div', undefined, 'lt-line'),
        remove = el('button', 'Entfernen');
      line.append(el('span', r.text + ' → ' + body(r.type === 'skip' ? null : r)), remove);
      $('own').append(line);
      remove.onclick = act(async () => {
        own = await api({ action: 'save', rows: own.filter((_, i) => i !== index) });
        showOwn();
      });
    }
    estimate();
  }
  $('add').onclick = act(async () => {
    const text = $('example').value,
      type = $('type').value;
    const [x, y, z] = Array.from(pane.querySelectorAll('.lt-dims input'), (n) => +n.value);
    const size = type === 'sphere' ? [x, x, x] : type === 'cylinder' ? [x, x, y] : [x, y, z];
    own = await api({ action: 'save', rows: [...own, { text, type, size }] });
    $('example').value = '';
    showOwn();
  });
  $('import').onchange = act(async () => {
    const f = $('import').files[0];
    $('import').value = '';
    if (!f) return;
    if (f.size > 500000) throw Error('Datei ist größer als 500 kB.');
    const rows = JSON.parse((await f.text()).replace(/^\uFEFF/, ''));
    if (!Array.isArray(rows)) throw Error('Bitte eine JSON-Liste auswählen.');
    own = await api({ action: 'save', rows: [...own, ...rows] });
    showOwn();
  });
  for (const k of ['epochs', 'count', 'repeat']) $(k).onchange = estimate;
  function answers() {
    $('answers').replaceChildren();
    if (!details) return;
    const filter = $('filter').value;
    for (const [i, r] of details.rows.entries()) {
      const old = details.before[i];
      if (
        (filter === 'error' && r.ok) ||
        (filter === 'worse' && (!old?.ok || r.ok)) ||
        (filter === 'better' && (!old || old.ok || !r.ok)) ||
        (filter === 'pairs' && i < 48)
      )
        continue;
      const line = fold((r.ok ? '✓ ' : '✕ ') + (i + 1) + ' · ' + r.text, 'Soll · ' + body(r.expected));
      line.className = r.ok ? 'lt-pass' : 'lt-fail';
      if (old) line.append(el('pre', 'Vorher  ' + old.raw));
      line.append(el('pre', 'Ergebnis  ' + r.raw));
      if (r.route)
        line.append(
          el('small', 'Zuständig · ' + (specialties[r.route] || (r.route === 'core' ? 'Grundkörper' : 'Unklar'))),
        );
      if (r.geometry?.size)
        line.append(
          el(
            'small',
            'Geometrie · ' + number(r.geometry.volume) + ' mm³ · ' + r.geometry.size.map(number).join(' × ') + ' mm',
          ),
        );
      $('answers').append(line);
    }
    if (!$('answers').childElementCount) $('answers').append(el('p', 'Keine passenden Aufgaben.'));
  }
  $('filter').onchange = answers;
  async function results() {
    const rev = ++request,
      r = state.records.find((v) => v.id === $('run').value);
    $('scores').replaceChildren();
    $('checklist').hidden = true;
    details = null;
    if (!r) {
      $('scores').append(el('p', 'Noch kein Prüflauf. „Nur prüfen“ testet das Modell ohne neue Gewichte.'));
      return;
    }
    const a = r.after,
      b = r.before;
    const metric = (title, x, total, prev) => {
      const line = el('div', undefined, 'lt-metric');
      const bar = el('progress');
      bar.max = total;
      bar.value = x;
      line.append(el('span', title), bar, el('b', (prev != null ? prev + ' → ' : '') + x + ' / ' + total));
      $('scores').append(line);
    };
    $('scores').append(
      el('h2', pct(a.correct, a.total) + ' richtig' + (r.adaptive || r.modules ? ' · feste Aufgaben' : '')),
      el('p', b ? 'Vorher → nachher auf denselben Aufgaben' : 'Einzelprüfung ohne Training'),
    );
    metric('Gesamt', a.correct, a.total, b?.correct);
    metric('Körper und Maße', a.created, a.positive, b?.created);
    metric('Richtig zurückgehalten', a.skipped, a.total - a.positive, b ? b.skipped : null);
    if (a.pairs != null) metric('Beide im Paar richtig', a.pairs, 16, b?.pairs);
    $('scores').append(
      el(
        'p',
        r.geometry.matched +
          ' von ' +
          a.positive +
          ' gewünschten Körpern im CAD-Kern bestätigt. ' +
          a.falseActions +
          ' unerwünschte Befehle · ' +
          a.invalid +
          (a.invalid === 1 ? ' ungültige Antwort.' : ' ungültige Antworten.'),
      ),
      el(
        'small',
        'Geprüft werden Körperart und Maße sowie Volumen und Außenmaße im CAD-Kern. Eine falsche Geometrie kann technisch gültig sein.',
      ),
    );
    const d = await api({ action: 'details', id: r.id });
    if (request !== rev) return;
    if (d.before.length) {
      const better = d.rows.filter((r, i) => r.ok && !d.before[i].ok).length;
      const worse = d.rows.filter((r, i) => !r.ok && d.before[i].ok).length;
      const change = el(
        'div',
        'Verbessert  ' +
          better +
          '   ·   Verschlechtert  ' +
          worse +
          '   ·   Unverändert  ' +
          (d.rows.length - better - worse),
        'lt-change',
      );
      $('scores').insertBefore(change, $('scores').children[2]);
    }
    if (r.modules) showModules(r, d);
    if (r.adaptive) {
      const { after, before, mix, next } = r.adaptive;
      const ranking = (items) =>
        Object.entries(items)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([k, v]) => k + ' (' + v + ')')
          .join(' · ');
      $('scores').append(
        el('h3', 'Neue Kontrollaufgaben'),
        el(
          'p',
          'Für diesen Lauf erzeugt und vom Training getrennt. Vergleiche die Treffer vor und nach demselben Lauf.',
        ),
      );
      metric('Gesamt', after.correct, after.total, before.correct);
      metric('Körper und Maße', after.created, after.positive, before.created);
      metric('Richtig zurückgehalten', after.skipped, after.total - after.positive, before.skipped);
      const group = el('details');
      group.append(el('summary', 'Alle ' + after.total + ' Kontrollaufgaben ansehen'));
      const list = el('div', undefined, 'lt-scroll');
      d.fresh.forEach((v, i) => {
        const old = d.freshBefore[i];
        const line = fold((v.ok ? '✓ ' : '✗ ') + v.category + ' · ' + v.text, 'Soll · ' + body(v.expected));
        line.className = v.ok ? 'lt-pass' : 'lt-fail';
        line.append(el('pre', 'Vorher  ' + old.raw), el('pre', 'Ergebnis  ' + v.raw));
        list.append(line);
      });
      group.append(list);
      $('scores').append(
        group,
        el('h3', 'Übungen nach Fehlertyp'),
        el('p', 'Häufigste Übungspaare in diesem Lauf · ' + ranking(mix)),
        el(
          'p',
          Object.keys(next).length
            ? 'Nächste Schwerpunkte nach Fehlerzahl · ' + ranking(next)
            : 'Keine zugeordneten Fehler. Die nächsten Übungspaare werden gleichmäßig gewichtet.',
        ),
        el('h3', 'Feste Aufgaben im Detail'),
      );
    }
    details = d;
    $('checklist').hidden = false;
    $('filter').value = 'all';
    answers();
    if (!state.current?.running) loss(d.loss);
  }
  function loss(values) {
    $('lossbox').hidden = !values?.length;
    if (values?.length) {
      chart($('curve'), values);
      $('loss').textContent =
        'Zuletzt ' +
        values.at(-1).toFixed(4) +
        ' · Kleine Werte zeigen, wie gut die Übungssätze gelernt wurden. Entscheidend sind die separaten Prüfungen.';
    }
  }
  let wallPair = null;
  const exercise = () => workshop.examples[Number($('exercise').value) - 1];
  $('exercise').append(new Option('Freier Einzelauftrag · bisherige Module', ''));
  let group;
  workshop.examples.forEach((v, i) => {
    if (!group || group.label !== v.section) {
      group = document.createElement('optgroup');
      group.label = v.section;
      $('exercise').append(group);
    }
    group.append(new Option(i + 1 + ' · ' + v.name, String(i + 1)));
  });
  const surveyOption = new Option('Bauteilprüfung · Muster oder eigene STEP-Datei', 'survey');
  const datumOption = new Option('Plattenbezug · gedrehte Teile und schräge Bohrungen', 'datum');
  const datumMode = () => $('exercise').value === 'datum';
  const inspecting = () => $('exercise').value === 'survey' || datumMode();
  $('part').append(...samples.map((v, i) => new Option(v.name, String(i))), new Option('Eigene STEP-Datei …', 'file'));
  function resetPart() {
    resetReply();
    $('fileArea').hidden = $('part').value !== 'file';
    $('inspectionPlot').hidden = true;
  }
  $('part').onchange = resetPart;
  $('lockPart').onchange = resetPart;
  $('stepFile').onchange = resetPart;
  for (const [label, text] of [
    ['Außenmaße', 'Miss die Außenmaße des Teils.'],
    ['Lochbild', 'Welche Bohrungen sind vorhanden?'],
    ['Sackloch', 'Wie tief ist das Sackloch von unten?'],
    ['Steg', 'Wie viel Steg bleibt an der linken Bohrung?'],
    ['Aufweiten', 'Weite die linke Bohrung auf Ø11 auf.'],
    ['Vertiefen', 'Sackloch von unten auf 9 mm Tiefe bringen.'],
    ['Wand', 'Wie stark ist die Wand der Buchse?'],
  ]) {
    const b = el('button', label);
    b.onclick = () => {
      resetPart();
      $('question').value = text;
      $('question').focus();
    };
    $('prompts').append(b);
  }
  for (const [label, text] of [
    ['Lokale Maße', 'Miss die Platte in ihren lokalen Achsen.'],
    ['Bezug oben', 'Wähle die obere Fläche als Bezugsfläche.'],
    ['Unterseite', 'Bestimme die Unterseite als Bezug.'],
    ['Neigung', 'Miss den Bohrwinkel zur Flächennormalen.'],
    ['Weglänge', 'Miss den Weg durch die schräge Bohrung.'],
    ['Öffnungen', 'Zeige Eintritt und Austritt der Bohrung.'],
    ['Rechts', 'Welche Neigung hat die rechte Bohrung?'],
  ]) {
    const button = el('button', label);
    button.onclick = () => {
      resetPart();
      $('question').value = text;
      $('question').focus();
    };
    $('datumPrompts').append(button);
  }
  async function inspectionInput() {
    const sample = $('part').value;
    const datum = datumMode(),
      locked = datum || $('lockPart').checked;
    if (sample !== 'file') return { sample: Number(sample), locked, datum };
    const f = $('stepFile').files[0];
    if (!f || !f.size || f.size > 2 * 1024 * 1024) throw Error('Bitte eine STEP-Datei bis 2 MiB auswählen.');
    return { bytes: new Uint8Array(await f.arrayBuffer()), locked, datum };
  }
  function displayPart(drawing) {
    const plot = $('inspectionPlot');
    plot.hidden = !drawing;
    plot.replaceChildren();
    if (!drawing) return;
    const canvas = el('canvas');
    canvas.width = 740;
    canvas.height = 390;
    const ctx = canvas.getContext('2d');
    const { part, selected, changed } = drawing;
    const [x, y] = part.min,
      [a, b] = part.size,
      s = Math.min(630 / a, 292 / b),
      x0 = (740 - s * a) / 2,
      y0 = (390 + s * b) / 2;
    ctx.fillStyle = '#15394b';
    ctx.strokeStyle = '#89b5c5';
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (part.ring) ctx.arc(370, 195, (s * a) / 2, 0, Math.PI * 2);
    else ctx.rect(x0, y0 - s * b, s * a, s * b);
    ctx.fill();
    ctx.stroke();
    ctx.font = 'bold 22px Segoe UI';
    ctx.textAlign = 'center';
    for (const h of part.holes) {
      const u = x0 + (h.x - x) * s,
        v = y0 - (h.y - y) * s,
        r = (h.diameter * s) / 2;
      ctx.fillStyle = h.type === 'through' ? '#07161f' : '#396077';
      ctx.strokeStyle = h.id === selected ? '#ffd18d' : '#80ebda';
      ctx.setLineDash(h.type === 'bottom' ? [6, 4] : []);
      ctx.beginPath();
      if (h.exit) {
        const dx = (h.exit[0] - h.x) * s,
          dy = (h.y - h.exit[1]) * s,
          theta = Math.atan2(dy, dx);
        const major = r / Math.cos((h.angle * Math.PI) / 180);
        ctx.setLineDash([6, 4]);
        ctx.ellipse(u + dx, v + dy, major, r, theta, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(u, v);
        ctx.lineTo(u + dx, v + dy);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.ellipse(u, v, major, r, theta, 0, Math.PI * 2);
      } else ctx.arc(u, v, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      if (changed?.id === h.id && changed.diameter !== h.diameter) {
        ctx.beginPath();
        ctx.arc(u, v, (changed.diameter * s) / 2, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = h.id === selected ? '#ffd18d' : 'white';
      const outline = changed?.id === h.id ? Math.max(r, (changed.diameter * s) / 2) : r;
      ctx.fillText(h.id, u, r < 15 ? v - outline - 7 : v + 8);
    }
    plot.append(
      canvas,
      el(
        'small',
        part.axes
          ? 'Lokale Draufsicht · Eintritt oben · Austritt gestrichelt · Ziel in Gelb'
          : 'Draufsicht · +X nach rechts · +Y nach oben · gestrichelt von unten · Ziel in Gelb',
      ),
    );
  }
  function selectExercise() {
    $('inspection').hidden = !inspecting();
    if (inspecting()) {
      const datum = datumMode();
      $('part').replaceChildren(
        ...(datum ? datumSamples : samples).map((v, i) => new Option(v.name, String(i))),
        new Option('Eigene STEP-Datei …', 'file'),
      );
      $('lockPart').parentElement.hidden = $('surveyHelp').hidden = $('prompts').hidden = datum;
      $('datumHelp').hidden = $('datumPrompts').hidden = !datum;
    }
    resetPart();
    resetReply();
    wallPair = null;
    const ex = exercise();
    $('sceneInfo').hidden = !ex;
    $('sceneText').textContent = ex ? workshop.scenes[ex.scene] : '';
    $('drillHelp').hidden = !!ex || inspecting() || !model(selected())?.modules;
    $('question').value = datumMode()
      ? 'Miss die Platte in ihren lokalen Achsen.'
      : inspecting()
        ? 'Welche Bohrungen sind vorhanden?'
        : (ex?.text ?? 'Quader 82 x 41 x 13 mm');
    $('question').placeholder = '';
  }
  $('exercise').onchange = selectExercise;
  function choose() {
    if (exercise() || inspecting()) {
      $('exercise').value = '';
      selectExercise();
    }
    history();
    moduleSettings();
    const runs = state.records.filter((r) => !r.bundled && (learns(r) ? r.id : r.parent) === selected()).reverse();
    $('run').replaceChildren(
      ...runs.map(
        (r) =>
          new Option(
            (r.add ? 'Modul' : r.mode === 'train' ? 'Training' : 'Prüfung') +
              ' · ' +
              (r.modules?.total || r.after.total) +
              (r.adaptive ? ' + ' + r.adaptive.after.total : '') +
              ' Aufgaben · ' +
              date(r.end),
            r.id,
          ),
      ),
    );
    $('run').hidden = !runs.length;
    if (!state.current?.running) {
      live(null);
      loss([]);
    }
    resetReply();
    results().catch(problem);
  }
  let preparing = '',
    generation = 0;
  function showMemory(info) {
    updateControls();
    $('memory').hidden = false;
    const ready = info?.phase === 'ready';
    const failed = info?.phase === 'error';
    $('reload').hidden = !failed;
    const mb = (n) => number(n / 1e6) + ' MB';
    $('ram').textContent = ready
      ? 'RAM · ' + info.count + (info.count === 1 ? ' Modul' : ' Module') + ' · ' + mb(info.ramBytes)
      : failed
        ? 'Laden fehlgeschlagen'
        : 'Modell und Module werden geladen …';
    const active = info?.active === 'core' ? 'Grundkörper' : specialties[info?.active];
    $('vram').textContent = ready
      ? (info.gpu || 'CPU') +
        ' · Grundmodell' +
        (active ? ' + ' + active : '') +
        ' · ' +
        mb(info.gpu === 'CPU' ? info.baseBytes : info.gpuBytes)
      : failed
        ? info.error
        : 'Formnaro prüft die Hardware und lädt Qwen.';
    $('swap').textContent = ready
      ? active
        ? 'Letzter Modultransfer aus dem RAM · ' + number(info.switchMs) + ' ms · ' + mb(info.slotBytes)
        : 'Ein Fachmodul wird erst bei Bedarf übertragen.'
      : '';
    $('memory').title =
      'Für Einzelaufträge im geöffneten Labor. Vor Training und Prüfserien wird der Speicher freigegeben.';
  }
  async function prepare(force = false) {
    if (
      (state.portable && !force) ||
      disposed ||
      !root.open ||
      !state.ready ||
      state.current?.running ||
      preparing === selected()
    )
      return;
    const parent = selected();
    if (!force && state.resident?.parent === parent && state.resident.phase !== 'off') return;
    const token = ++generation;
    preparing = parent;
    showMemory(null);
    try {
      const s = await api({ action: 'prepare', parent });
      if (token === generation && root.open && selected() === parent) {
        state.resident = s.resident;
        showMemory(s.resident);
      }
    } catch (error) {
      if (token === generation) showMemory({ phase: 'error', error: error.message });
    } finally {
      if (token === generation) preparing = '';
      updateControls();
    }
  }
  function releaseMemory() {
    ++generation;
    preparing = '';
    state.resident = null;
    $('memory').hidden = true;
    resetReply();
    void api({ action: 'release' }).catch(() => {});
  }
  root.addEventListener('close', releaseMemory);
  $('reload').onclick = () => prepare(true);
  $('model').onchange = () => {
    hideUpdate();
    problem();
    choose();
    void prepare();
  };
  $('run').onchange = () => results().catch(problem);
  function live(j) {
    updateControls();
    const active = !!j?.running;
    for (const k of [
      'train',
      'test',
      'ask',
      'model',
      'kind',
      'epochs',
      'count',
      'name',
      'repeat',
      'add',
      'import',
      'jump',
    ])
      $(k).disabled = active || !state.ready;
    $('question').disabled = active;
    $('exercise').disabled = active;
    for (const v of $('inspection').querySelectorAll('button,input,select')) v.disabled = active;
    if (pending) $('ask').disabled = true;
    for (const k of ['replyValue', 'replyGo', 'cancelReply']) $(k).disabled = active;
    if (replyJob && replyJob.id === j?.id) {
      if (active)
        $('replyGo').textContent = pending?.language === 'en' ? 'Checking your reply …' : 'Angaben werden geprüft …';
      else {
        const { id, input } = replyJob;
        replyJob = null;
        displayedJob = id;
        if (pending && pending.parent === selected() && pending.text === $('question').value) {
          $('replyGo').textContent = pending?.language === 'en' ? 'Continue' : 'Antwort übernehmen';
          if (j.phase === 'done' && j.reply && typeof j.answer === 'string') acceptReply(input, j.answer);
          else problem(Error(j.error || 'Antwort nicht übernommen. Bitte versuche es erneut.'));
        }
      }
    }
    for (const button of $('tryGap').parentElement.querySelectorAll('button')) button.disabled = active;
    $('stop').hidden = !active;
    for (const button of $('own').querySelectorAll('button')) button.disabled = active;
    $('stop').disabled = !!j?.stopping;
    $('tracks').replaceChildren();
    $('timing').replaceChildren();
    $('latest').textContent = '';
    $('device').textContent = '';
    if (!j) {
      $('phase').textContent = 'Bereit für einen lokalen Lauf';
      $('latest').textContent = model(selected())?.modules
        ? '„Nur prüfen“ vergleicht die Grundkörper allein mit den aktiven Modulen. Für einen Einzelauftrag nach unten zu „Ausgewähltes Modell ausprobieren“ gehen.'
        : 'Das Labor prüft vor und nach dem Training dieselben Aufgaben. Ein zusätzliches Fachmodul erhält eigene Gewichte.';
      return;
    }
    const ev = j.event,
      seconds = ((j.end || Date.now()) - j.start) / 1000;
    $('phase').textContent =
      (j.stopping && active ? 'Abbruch angefordert' : phases[j.phase] || j.phase) + ' · ' + (j.name || label(j.parent));
    if (j.error) problem(Error(j.error));
    if (
      j.mode === 'ask' &&
      !j.reply &&
      j.phase === 'done' &&
      j.answer != null &&
      selected() === j.parent &&
      displayedJob !== j.id
    ) {
      displayedJob = j.id;
      $('answer').textContent = j.answer;
      displayPart(j.drawing);
      if (j.wallPair && exercise()) {
        wallPair = j.wallPair;
        $('sceneText').textContent = 'Offene Rückfrage zur Hülse Ø' + wallPair[0] + ', Länge ' + wallPair[1];
        $('question').value = '';
        $('question').placeholder = 'Wand 3';
      }
      if (j.followUp && j.followUp.text === $('question').value) {
        const { field, text, questions, language } = j.followUp;
        $('conflictHint').textContent =
          language === 'en'
            ? 'Correct the original request and try again.'
            : 'Ändere den Widerspruch direkt im Einzelauftrag und wähle „Antwort erzeugen“.';
        if (field === 'conflict') $('conflictHint').hidden = false;
        else {
          pending = {
            text,
            original: text,
            language,
            multi: !!model(j.parent)?.modules?.active?.[language === 'en' ? 'replyEn' : 'reply'],
            accepted: {},
            parent: j.parent,
            index: 0,
            values: [],
            questions: questions?.length ? questions : [{ field, question: j.answer }],
          };
          showStep();
        }
      }
    }
    const timed = active && ev.phase === j.phase && ev.seconds && ev.done >= (ev.phase === 'train' ? 80 : 16);
    const remaining = timed ? ((ev.total - ev.done) * ev.seconds) / ev.done : null;
    $('timing').append(
      row('Gesamtdauer', duration(seconds)),
      row('Rest dieser Phase', active ? (timed ? 'ca. ' + duration(remaining) : 'Wird ermittelt') : '–'),
      row(
        ev.phase === 'train' ? 'Beispiele pro Sekunde' : 'Aufgaben pro Sekunde',
        timed ? number(ev.done / ev.seconds) : '–',
      ),
    );
    const track = (title, n, total, hits) => {
      const line = el('div', undefined, 'lt-metric'),
        bar = el('progress');
      bar.max = total;
      bar.value = n || 0;
      line.append(
        el('span', title + (hits != null ? ' · ' + hits + ' richtig' : '')),
        bar,
        el('b', number(n || 0) + ' / ' + number(total)),
      );
      $('tracks').append(line);
    };
    if (j.phase === 'reply') track('Antworten', ev.done, ev.total);
    if (j.phase === 'dialog') track('Dialoge', ev.done, ev.total);
    if (j.phase === 'clarify') track('Rückfragen', ev.done, ev.total);
    if (j.phase === 'language') track('Einzelaufträge', ev.done, ev.total);
    if (j.phase === 'transfer') track('Sprachtests', ev.done, ev.total);
    if (j.phase === 'geometry' && j.cad) track('CAD-Befehle', j.cad.done, j.cad.total);
    if (j.phase === 'encode') track('Vorbereiten', ev.done, ev.total);
    if (learns(j) || (j.mode === 'test' && j.checks > 112)) track('Vorher', j.pre, j.checks, j.preHits);
    if (learns(j)) {
      track('Training', j.trained, j.size);
      if (active) loss(j.curve);
    }
    if (j.mode !== 'ask') track('Prüfung', j.post, j.checks, j.postHits);
    if (active && learns(j) && j.phase === 'train' && ev.seconds && ev.done >= 80 && j.preSeconds) {
      $('tracks').append(
        el(
          'small',
          'Training und Schlussprüfung noch etwa ' +
            duration(remaining + j.preSeconds) +
            ' zuzüglich Speichern und Laden.',
        ),
      );
    }
    $('latest').textContent =
      active && j.phase === 'geometry' && j.cad?.latest
        ? 'In Prüfung · ' + j.cad.latest
        : active && ev.phase === j.phase && ev.latest
          ? 'Zuletzt · ' + ev.latest
          : j.phase === 'done' && learns(j)
            ? 'Neue Version gespeichert. Das Ausgangsmodell bleibt verfügbar.'
            : '';
    $('device').textContent = [
      j.gpu || (active ? 'Hardware wird geprüft …' : null),
      j.fallback ? 'Nach GPU-Fehler auf CPU neu gestartet' : null,
      j.batch && learns(j) ? (j.batch === 1 ? '1 Beispiel pro Schritt' : j.batch + ' Beispiele pro Schritt') : null,
      ev.epoch ? 'Durchgang ' + ev.epoch + ' / ' + j.epochs : null,
      ev.steps ? 'Schritt ' + ev.steps : null,
      ev.peakMiB || j.stats?.peakMiB ? number(ev.peakMiB || j.stats.peakMiB) + ' MiB Spitze' : null,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  let offer = '',
    scanning = false,
    switching = false;
  function updateControls() {
    const busy = !!state.current?.running || switching;
    $('scan').disabled = busy || scanning;
    $('activate').disabled =
      busy || scanning || !!pending || !!preparing || state.resident?.phase === 'loading' || !state.ready;
    $('activate').title = pending ? 'Bitte die offene Rückfrage zuerst abschließen oder abbrechen.' : '';
    if (offer) $('activate').textContent = pending ? 'Erst Rückfrage abschließen' : 'Update übernehmen';
  }
  function hideUpdate() {
    offer = '';
    $('update').hidden = true;
  }
  function notice(title, text, id = '') {
    offer = id;
    $('update').hidden = false;
    $('updateTitle').textContent = title;
    $('updateText').textContent = text;
    $('activate').hidden = !offer;
    updateControls();
  }
  function options(records, preferred) {
    state.records = records;
    snapshot = records.map((r) => r.id).join(',') + '|';
    $('model').replaceChildren(
      new Option('Qwen3-0.6B · Original', 'base'),
      ...models()
        .filter((r) => !r.bundled || r.id === state.bundledCore || r.id === state.bundledParent)
        .map((r) => new Option((r.bundled ? r.name : compactName(r)) + ' · ' + r.id.slice(0, 6), r.id)),
    );
    $('model').value = preferred;
  }
  async function scan(manual) {
    if (disposed || !snapshot || scanning || locked || switching || state.current?.running) return;
    scanning = true;
    updateControls();
    try {
      const result = await api({ action: 'scan', known: state.records.length });
      if (disposed || result.busy || (!manual && !result.records)) return;
      // Only extend the list. Rebuilding the form would cancel a pending question.
      if (result.records && result.records.length > state.records.length) options(result.records, selected());
      const latest = models()
        .filter((r) => !r.bundled)
        .at(-1);
      const skipped = result.skipped
        ? ' · ' + result.skipped + ' unvollständige oder unpassende Einträge übersprungen'
        : '';
      if (latest && latest.id !== selected()) {
        const name = compactName(latest).split(' + ').slice(0, 2).join(' + ');
        notice(
          'Modellupdate verfügbar · ' + name + ' · ' + latest.id.slice(0, 6),
          'Lokal bereitgestellt. Dein bisheriges Modell bleibt auswählbar.' + skipped,
          latest.id,
        );
      } else if (manual) {
        notice('Kein neueres Modell gefunden', 'Lokaler Modellordner geprüft' + skipped);
      }
    } catch (e) {
      if (manual) notice('Suche fehlgeschlagen', e.message);
    } finally {
      scanning = false;
      updateControls();
    }
  }
  $('scan').onclick = () => scan(true);
  $('activate').onclick = async () => {
    if (!offer || locked || switching || $('activate').disabled) return;
    const id = offer,
      token = ++generation;
    switching = true;
    pane.inert = true;
    notice('Modell wird geladen …', 'Geänderte Module werden im Arbeitsspeicher bereitgestellt.');
    try {
      const info = await api({ action: 'activate', parent: id });
      if (token !== generation || !root.open) return;
      state.resident = info;
      const question = $('question').value;
      $('model').value = id;
      choose();
      $('question').value = question;
      showMemory(info);
      notice('Modellupdate aktiv · ' + id.slice(0, 6), 'Unter „Ausgangsmodell“ kannst du jederzeit zurückwechseln.');
    } catch (e) {
      if (token !== generation || !root.open) return;
      notice('Modellwechsel fehlgeschlagen', 'Die bisherige Auswahl bleibt erhalten. ' + e.message, id);
      void prepare(true);
    } finally {
      switching = false;
      pane.inert = false;
      if (!root.open) hideUpdate();
      updateControls();
    }
  };
  function apply(s) {
    state = s;
    if (s.portable && !$('count').querySelector('[value="4"]')) {
      $('count').prepend(new Option('4 · Probelauf', '4'));
      $('count').value = '4';
      $('setupTitle').after(
        el(
          'p',
          'Formnaro nutzt automatisch eine geeignete NVIDIA-Grafikkarte, sonst die CPU. Das aktive Gerät siehst du während des Laufs. Eigene Versionen werden separat gespeichert.',
        ),
      );
    }
    const j = s.current;
    const signature = s.records.map((r) => r.id).join(',') + '|';
    if (snapshot !== signature) {
      const preferred = snapshot
        ? learns(j) && j.phase === 'done'
          ? j.id
          : selected()
        : models()
            .filter((r) => !r.bundled)
            .at(-1)?.id ||
          s.bundledCore ||
          'base';
      hideUpdate();
      options(s.records, preferred);
      choose();
      estimate();
    }
    if (s.ready && !j?.error && $('error').textContent.startsWith('Bitte im KI-Chat')) problem();
    if (!s.ready)
      problem(
        Error(
          s.portable
            ? 'Bitte im KI-Chat unter „Lokale KI“ Qwen laden oder den Modellordner wählen.'
            : 'Trainingsumgebung fehlt. Python und Qwen3 im lokalen Labor prüfen.',
        ),
      );
    if (j?.running && j.mode !== 'ask') $('memory').hidden = true;
    else if (root.open) {
      if (s.resident?.parent === selected()) showMemory(s.resident);
      else if (!j?.running && !pane.hidden) void prepare();
    }
    live(j);
  }
  async function refresh() {
    if (disposed || inFlight || switching) return;
    inFlight = true;
    const marker = lastJob;
    try {
      if (localAI && !state.ready && root.open) {
        const modelState = await localAI({ action: 'state' });
        if (!modelState.ready && !modelState.busy) await localAI({ action: 'check' });
      }
      const s = await api({ action: 'state' });
      if (marker === lastJob && !switching && s.records.length >= state.records.length) apply(s);
    } catch (e) {
      problem(e);
    } finally {
      inFlight = false;
    }
  }
  for (const mode of ['train', 'test', 'ask'])
    $(mode).onclick = act(async () => {
      lastJob = String(Date.now());
      resetReply();
      displayPart(null);
      const survey = mode === 'ask' && inspecting() ? await inspectionInput() : undefined;
      const s = await api({
        survey,
        action: 'start',
        mode: mode === 'train' && $('kind').value ? 'module' : mode,
        add: $('kind').value,
        replace: !!model(selected())?.modules?.active?.[$('kind').value],
        parent: selected(),
        name: $('name').value,
        count: +$('count').value,
        epochs: +$('epochs').value,
        repeat: +$('repeat').value,
        text: $('question').value,
        ...(mode === 'ask' && exercise() ? { workshop: wallPair ? 'gap' : exercise().scene, wallPair } : {}),
      });
      lastJob = s.current.id;
      if (mode !== 'ask') root.querySelector('.lab-body').scrollTop = 0;
      apply(s);
    });
  $('stop').onclick = act(async () => apply(await api({ action: 'stop' })));
  $('jump').onclick = () => {
    $('setupTitle').scrollIntoView({ block: 'center' });
  };
  $('folder').onclick = act(() => api({ action: 'folder' }));
  api({ action: 'examples' })
    .then((rows) => {
      own = rows;
      showOwn();
    })
    .catch(problem);
  const updateTimer = setInterval(() => {
    if (!pane.hidden && root.open && !inFlight) void scan(false);
  }, 10000);
  const timer = setInterval(() => {
    if (!pane.hidden && root.open && (state.current?.running || state.resident?.phase === 'loading')) void refresh();
  }, 650);
  return {
    refresh,
    dispose() {
      disposed = true;
      root.removeEventListener('close', releaseMemory);
      releaseMemory();
      clearInterval(timer);
      clearInterval(updateTimer);
    },
  };
}

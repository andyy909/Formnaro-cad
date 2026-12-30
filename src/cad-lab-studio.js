import { compactLadders } from './cad-lab-compact-plan.js';

export const studioModes = {
  standard: ['Standardbenchmark', 40, 100, 'Eine Aufgabe je Bereich, bei jeder Variante dieselbe Auswahl für alle Modelle.'],
  motionCell: ['R6 · Arbeitszelle', 9, 4, 'R6-Transporte mit Bahnplaner. Je Aufgabe höchstens zwei Antworten einschließlich Messung. Eine Runde umfasst zwei Modelle und maximal acht Aufrufe.'],
  motionArm: ['Roboterarm 3D · R6', 9, 4, 'Einzelprüfung oder beide Aufgaben am räumlichen R6-Hüllmodell. Höchstens zwei Modellaufrufe je Versuch, davon eine optionale Bahnabfrage.'],
  motionMatch: ['Modellvergleich Bewegung', 65, 72, 'Zwölf Aufgaben in vier Schwierigkeitsstufen mit kontinuierlicher Kollisionsprüfung. Alle Modelle bearbeiten alle Stufen. Gleiche Variante, Vorgaben und Versuchszahl zum Vergleichen wählen.'],
  motionFinal: ['Bewegungsfinale', 20, 24, 'Drei Zusatzaufgaben mit engen Winkel-, Zeit- und Passungsgrenzen.'],
  constructorTest: ['Konstrukteursprüfung', 90, 180, 'Änderungen, Mechanik, freie Einzelteile und Baugruppen, ebene Mechanismen, Bewegungsplanung, Rückwärtsplanung und Bestandsmodelle.'],
  adaptive: ['Grenztest', 90, 200, 'Steigende Anforderungen je Bereich. Nach der ersten fachlich ungelösten Stufe endet dieser Bereich.'],
  diagnosis: ['Werkzeugdiagnose', 25, 50, 'Gleiche Zeichnungsaufträge ohne Kurven und mit gezieltem Abruf einzelner Ansichten. Bei Fehlschlägen eine separate Rückfrage an das Modell.'],
  catalogue: ['Aufgabenkatalog', 240, 480, 'Alle Aufgaben oder einen einzelnen Bereich prüfen.'],
};
export const motionExam = kind => kind === 'motionCell' || kind === 'motionArm' || kind === 'motionMatch' || kind === 'motionFinal';
export const pathModes = { auto: 'Mit Bahnplaner', manual: 'Nur eigene Wegpunkte' };
export const briefs = { precise: 'Präzise Vorgaben', user: 'Benutzerauftrag', goal: 'Zielbeschreibung' };
export const studioKind = (kind) => Object.hasOwn(studioModes, kind);
const expertAreas = new Set(['shift','cell-shift-9','cell-shift-10']);
export const r6Selections = {
  motionArm: [
    ['', 'Vergleich · Stufen 1 und 2'],
    ['arm-post', '1 · Schwenk über eine Sperre'],
    ['arm-passage', '2 · Zwischen Stütze und Überbau'],
  ],
  motionCell: [
    ['shift', 'Expertenvergleich · Stufen 9 und 10'],
    ['', 'Vergleich · Stufen 4 und 7'],
    ['cell-carry', '3 · Einzeltransport'],
    ['cell-gate', '4 · Greiffalle'],
    ['cell-sort', '5 · Sortieren'],
    ['cell-swap', '6 · Umgreifen'],
    ['cell-cycle', '7 · Blockierte Zelle'],
    ['cell-locked', '8 · Machbarkeit'],
    ['cell-shift-9', '9 · Härten und Prüfen'],
    ['cell-shift-10', '10 · Gekoppelte Platzwechsel'],
  ],
};
export const cellVersion = area => expertAreas.has(area) ? 28 : 27;
export function motionPlanLabel(kind, { pathMode, seed, brief, attempts, area }) {
  return [studioModes[kind][0], pathModes[pathMode], 'Variante ' + seed, briefs[brief], attempts + '×'].join(' · ') + (Object.hasOwn(r6Selections,kind)&&area?' · '+area:'');
}
const photoTasks = [
  ['calibrated', 'Platte mit Referenzmaß'], ['missing-scale', 'Fehlenden Maßstab erkennen'],
  ['perspective', 'Perspektivisch aufgenommene Platte'], ['openings-4', 'Vier versetzte Öffnungen'],
  ['openings-8', 'Acht versetzte Öffnungen'], ['multiview-live', 'Teil aus drei Ansichten'],
];

export async function studioPlan(kind, { seed = 1, brief = 'user', attempts = 1, area = '', pathMode = 'auto' } = {}) {
  const motion = motionExam(kind);
  if(kind==='motionCell' && (attempts!==1||pathMode!=='auto'||brief!=='user')) throw Error('R6-Zelle nur mit Bahnplaner und einem Versuch.');
  if ((motion && !Object.hasOwn(pathModes, pathMode)) || !studioKind(kind) || !Number.isInteger(seed) || seed < 1 || seed > 9999 ||
      !Object.hasOwn(briefs, brief) || ![1, 3].includes(attempts)) throw Error('Ungültiger Prüfplan.');
  const [{ designTasks }, { engineeringTasks }, { projectTasks }, { assemblyTasks }, { planarTasks }, { routeTasks }, { returnTasks }] = await Promise.all([
    import('./cad-lab-design.js'), import('./cad-lab-engineering.js'), import('./cad-lab-projects.js'), import('./cad-lab-assemblies.js'), import('./cad-lab-planar.js'), import('./cad-lab-routing.js'), import('./cad-lab-return-paths.js'),
  ]);
  const [name, minutes, calls] = studioModes[kind];
  const ladders = new Map();
  function add(domain, task) {
    if (!ladders.has(domain)) ladders.set(domain, { label: domain, tasks: [] });
    ladders.get(domain).tasks.push({ ...task, ...(motion ? {pathMode} : {}), requests: ['motionCell','motionArm'].includes(kind) ? 2 : Math.max(3, task.requests) });
  }
  const fixed = (domain) => compactLadders.get(domain).tasks;
  const drawings = fixed('Zeichnungsgrenze');
  if (kind === 'motionCell') {
    const {cellTasks,cellTraining}=await import('./cad-lab-cell.js');
    let chosen;
    if (expertAreas.has(area)){
      if (seed>2) throw Error('Für die Expertenprüfung Variante 1 oder 2 wählen.');
      const {expertCells}=await import('./cad-lab-cell-expert.js');
      chosen=expertCells(seed).filter(t=>area==='shift'||t.id===area);
    } else {
      const pair = cellTasks(seed);
      chosen = area ? [...pair, ...cellTraining(seed)].filter(t=>t.id===area) : pair;
    }
    for(const task of chosen) add(task.category,task);
  } else if (kind === 'motionArm') {
    const { spatialTasks } = await import('./cad-lab-spatial-arm.js');
    for (const task of spatialTasks(seed)) if(!area || task.id===area) add(task.category,task);
  } else if (kind === 'motionFinal') {
    const { finalTasks } = await import('./cad-lab-motion-match.js');
    for (const task of finalTasks(seed,brief)) add(task.category,task);
  } else if (kind === 'motionMatch') {
    const { matchTasks } = await import('./cad-lab-motion-match.js');
    for (const task of matchTasks(seed, brief, routeTasks(seed, brief))) add(task.category,task);
  } else if (kind === 'diagnosis') {
    for (const stage of [5, 2, 7]) for (const curves of [false, true]) {
      const task = drawings[stage - 1];
      const suffix = curves ? 'Kurven auf Abruf' : 'ohne Kurven';
      add('Werkzeugdiagnose', { ...task, curves, requests: 5, id: task.id + (curves ? '-on-demand' : '-base'), label: task.label + ' · ' + suffix });
    }
  } else {
    for (const task of [...designTasks(seed, brief), ...engineeringTasks(seed, brief), ...assemblyTasks(seed, brief), ...planarTasks(seed, brief), ...routeTasks(seed, brief), ...returnTasks(seed, brief), ...projectTasks(seed, brief)])
      add(task.category, task);
    for (const task of fixed('Plattengrenze').filter(t => t.check === 'fixture').sort((a,b) => a.fixtureStage - b.fixtureStage))
      add(task.fixtureStage === 6 ? 'Zeichnungen' : 'Baugruppen', task);
    for (const task of drawings) add('Zeichnungen', { ...task, curves: true, requests: 5 });
    for (const task of fixed('STL-Grenze')) add('STL-Grenze', task);
    for (const [id, label] of photoTasks) add('Fotogrenze', { id: 'photo-' + id, label, photoVariant: seed, seconds: 180, requests: 4 });
    for (const [domain, ladder] of ladders) {
      if (kind === 'standard') {
        // Rotate independently from the six size presets of the design cases.
        const offset = Math.floor((seed - 1) / 6);
        ladder.tasks = [ladder.tasks[(seed - 1 + offset) % ladder.tasks.length]];
      }
      if (kind === 'constructorTest' && !['Änderungen','Mechanik','Freie Konstruktion','Freie Baugruppen','Ebene Mechanismen','Bewegungsplanung','Rückwärtsplanung','Bestandsmodelle'].includes(domain)
          || kind === 'catalogue' && area && area !== domain) ladders.delete(domain);
    }
  }
  for (const [id,label] of [['STL-Grenze','STL und Konvertierung'],['Fotogrenze','Foto und Ansichten']])
    if (ladders.has(id)) ladders.get(id).label = label;
  if (!ladders.size) throw Error('Dieser Prüfbereich ist nicht verfügbar.');
  const label = motion ? motionPlanLabel(kind, { pathMode, seed, brief, attempts, area }) : name + (kind === 'catalogue' && area ? ' · ' + area : '') +
    (kind === 'diagnosis' ? '' : ' · Variante ' + seed + ' · ' + briefs[brief]) + ' · ' + attempts + '×';
  const tasks = [...ladders.values()].flatMap(ladder => ladder.tasks);
  const duration = Math.ceil(tasks.reduce((sum, task) => sum + task.seconds, 0) / 60);
  const steps = tasks.reduce((sum, task) => sum + task.requests, 0);
  const limits = { label,...(Object.hasOwn(r6Selections,kind)?{area}:{}), ...(motion ? { version: kind==='motionCell'?cellVersion(area):kind === 'motionArm' ? 26 : 25, pathMode } : { version: 22 }), minutes: Math.min(minutes, duration + 1) * attempts, requests: steps * attempts,
    maxModelRequests: Math.min(calls, Object.hasOwn(r6Selections,kind) ? steps : 2 * steps) * attempts, attempts, seed, brief, photos: ladders.has('Fotogrenze'),
    budget: { mode: 'per-task', invalidOutputGetsCorrection: kind!=='motionCell' } };
  return { limits, ladders };
}

import { createCadAutomationAccess } from './cad-automation-access.js';
import { runCadAIRequest } from './cad-ai-request.js';
import { showLabProject, showLabProposal } from './cad-lab-preview-assets.js';
import { createCadProjectParameters, cadProjectParameterProblems } from './cad-project-parameters-data.js';

const box = (size, pos, solid = true) => ({ type: 'box', size, pos, solid });
const round = (d, h, pos, solid = true, rot = [0, 0, 0]) =>
  ({ type: 'cylinder', size: [d, d, h], pos, solid, rot });
const batch = (commands) => ({ kind: 'batch', commands });

function build(parts, name = 'Werkstück') {
  const commands = parts.map((part, i) => ({ op: 'create', ...part, as: 'p' + i }));
  if (commands.length === 1) return [{ ...commands[0], name, as: 'body' }];
  return [...commands, { op: 'group', targets: commands.map(c => '$' + c.as), name, as: 'body' }];
}

function creations(add, n) {
  const l = 64 + 2 * n, h = 8 + n, d = 6 + n, r = 14 + n;
  const plate = box([l, 40, h], [0, 0, h / 2]);
  const bore = (x, y) => round(d, h + 4, [x, y, h / 2], false);
  const basic = 'Grundgeometrie';
  const base = `Platte ${l} × 40 × ${h} mm`;
  add(basic, 'spacer', 'Distanzhülse', `Hülse Ø${2 * r}, Höhe ${h}, innen Ø${d} durchgehend`,
    [round(2 * r, h, [0, 0, h / 2]), bore(0, 0)]);
  add(basic, 'flange', 'Vierlochflansch', `Rundflansch Ø${l} × ${h}, vier Durchgänge Ø${d} auf Lochkreis Ø40 ab +X in 90°-Schritten`,
    [round(l, h, [0, 0, h / 2]), bore(20, 0), bore(0, 20), bore(-20, 0), bore(0, -20)]);
  add(basic, 'tray', 'Flache Schale', `${base} mit oben offener Rechtecktasche, umlaufend 4 mm Wand und 3 mm Boden`,
    [plate, box([l - 8, 32, h], [0, 0, h / 2 + 3], false)]);
  add(basic, 'frame', 'Rechteckrahmen', `${base} mit mittigem durchgehendem Ausschnitt und umlaufend ${d} mm Stegbreite`,
    [plate, box([l - 2 * d, 40 - 2 * d, h + 4], [0, 0, h / 2], false)]);
  add(basic, 'slot', 'Langloch', `${base} mit mittigem durchgehendem Langloch in X, Gesamtlänge ${32 + d}, Breite ${d}, halbrunde Enden`,
    [plate, box([32, d, h + 4], [0, 0, h / 2], false), bore(-16, 0), bore(16, 0)]);
  add(basic, 'key', 'Ausgeklinkte Ecke', `${base}, oben rechts in der Draufsicht (+X,+Y) eine rechteckige Ecke ${r} × ${d} über die volle Dicke ausklinken`,
    [plate, box([r + 4, d + 4, h + 4], [l / 2 - r / 2 + 2, 22 - d / 2, h / 2], false)]);

  const space = 'Räumliches Modellieren';
  const acrossY = [-90, 0, 0], acrossX = [0, 90, 0];
  const wall = box([l, 8, 30], [0, 16, h + 15]);
  add(space, 'angle', 'Befestigungswinkel', `${base}, an +Y oben ein außen bündiger Steg über die ganze Länge, 8 dick und 30 hoch. Steg quer in Y bei X=0 und Z=${h + 18} mit Ø${d} durchbohren`,
    [plate, wall, round(d, 12, [0, 16, h + 18], false, acrossY)]);
  add(space, 'fork', 'Gabelkopf', `${base}, oben zwei außen bündige Wangen an ±X, je 8 × 40 × 30. Koaxiale Durchgänge in X durch beide Wangen, Ø${d}, Y=0, Höhe 16 über der Platte`,
    [plate, ...[-1, 1].map(s => box([8, 40, 30], [s * (l / 2 - 4), 0, h + 15])),
      round(d, l + 4, [0, 0, h + 16], false, acrossX)]);
  add(space, 'shaft', 'Abgesetzte Welle', `Welle in X, Achse Y=0 und Z=${r}. Mittig Ø${2 * r} über 30 Länge, beidseitig je Ø16 über 20 Länge. Am rechten Ende bei X=25 eine vertikale Querbohrung Ø${d} durchsetzen`,
    [round(2 * r, 30, [0, 0, r], true, acrossX), round(16, 70, [0, 0, r], true, acrossX),
      round(d, 22, [25, 0, r], false)]);
  add(space, 'bridge', 'Brücke', `Brücke, Außenmaße ${l} × 40 × 36, unten von Y− bis Y+ ein mittiger Durchlass in X ${l - 20} breit und 26 hoch. Oben mittig Ø${d} senkrecht durch den Querträger`,
    [box([l, 40, 36], [0, 0, 18]), box([l - 20, 44, 28], [0, 0, 12], false),
      round(d, 14, [0, 0, 31], false)]);
  add(space, 'blind', 'Gegenläufige Sacklöcher', `Block ${l} × 40 × 32. Mittig in beiden X-Stirnflächen flache Sacklöcher, links Ø${d} und 20 tief, rechts Ø${d + 4} und 26 tief`,
    [box([l, 40, 32], [0, 0, 16]), round(d, 22, [9 - l / 2, 0, 16], false, acrossX),
      round(d + 4, 28, [l / 2 - 12, 0, 16], false, acrossX)]);
  add(space, 'cross', 'Kreuzkanal', `Block ${l} × 40 × 32. Zwei mittige Durchgangskanäle auf Z=16, in X Ø${d}, in Y Ø${d + 4}. Sie treffen sich im Inneren`,
    [box([l, 40, 32], [0, 0, 16]), round(d, l + 4, [0, 0, 16], false, acrossX),
      round(d + 4, 44, [0, 0, 16], false, acrossY)]);
}

function changes(add, n) {
  const d = 6 + n, h = 10 + n;
  const plate = box([80, 40, h], [0, 0, h / 2]);
  const hole = (x, y = 0) => round(d, h + 4, [x, y, h / 2], false);
  const edit = (id, label, name, start, end, instruction, shape, fields) => {
    const prompt = `Setze den Projektparameter ${name} von ${start} auf ${end} mm. ${instruction} ` +
      `Binde die abhängigen Maße an ${name}, damit auch spätere Änderungen automatisch mitlaufen.`;
    add('Änderungen', id, label, prompt, shape(end), {
      start: shape(start), parameter: { name, start, end, fields, probe: end + 2, expected: shape(end + 2) },
    });
  };
  edit('pitch', 'Symmetrisches Lochpaar', 'Abstand', 30 + n, 42 + n,
    'Lege die beiden Bohrungen symmetrisch zum Ursprung auf die X-Achse, mit diesem Mittenabstand.',
    a => [plate, hole(-a / 2), hole(a / 2)], [[1, 'pos.0', '-Abstand / 2'], [2, 'pos.0', 'Abstand / 2']]);
  edit('margin', 'Konstanter Randabstand', 'Laenge', 62 + n, 80 + n,
    'Die Platte wächst symmetrisch in X. Beide Bohrungsachsen bleiben jeweils 10 mm von ihrer Stirnseite entfernt.',
    l => [box([l, 40, h], plate.pos), hole(10 - l / 2), hole(l / 2 - 10)],
    [[0, 'size.0'], [0, 'pos.0', '0'], [1, 'pos.0', '10 - Laenge / 2'], [2, 'pos.0', 'Laenge / 2 - 10']]);
  edit('web', 'Rahmenstärke', 'Steg', 4 + n, 8 + n, 'Der Ausschnitt soll auf allen vier Seiten diese Rahmenstärke lassen.',
    t => [plate, box([80 - 2 * t, 40 - 2 * t, h + 4], plate.pos, false)],
    [[1, 'size.0', '80 - 2 * Steg'], [1, 'size.1', '40 - 2 * Steg'], [1, 'pos.0', '0'], [1, 'pos.1', '0']]);
  edit('sleeve', 'Wand der Hülse', 'Innen', 12 + n, 18 + n, 'Ändere den Innendurchmesser und halte die radiale Wandstärke bei 4 mm.',
    a => [round(a + 8, h, plate.pos), round(a, h + 4, plate.pos, false)],
    [[1, 'size.0'], [1, 'size.1'], [0, 'size.0', 'Innen + 8'], [0, 'size.1', 'Innen + 8'], [0, 'pos.0', '0'], [0, 'pos.1', '0'], [1, 'pos.0', '0'], [1, 'pos.1', '0']]);
  edit('floor', 'Taschenboden', 'Dicke', h, h + 4, 'Die Unterseite bleibt auf Z=0 und der Boden der oben offenen Tasche 3 mm dick.',
    t => [box([80, 40, t], [0, 0, t / 2]), box([36, 20, t], [0, 0, t / 2 + 3], false)],
    [[0, 'size.2'], [0, 'pos.2', 'Dicke / 2'], [1, 'size.2'], [1, 'pos.2', 'Dicke / 2 + 3']]);
  edit('paired', 'Gemeinsamer Bohrdurchmesser', 'Nennmass', d, d + 2,
    'Die linke Durchgangsbohrung bekommt das Nennmaß als Durchmesser, die rechte stets 2 mm mehr.',
    a => [plate, round(a, h + 4, [-16, 0, h / 2], false), round(a + 2, h + 4, [16, 0, h / 2], false)],
    [[1, 'size.0'], [1, 'size.1'], [2, 'size.0', 'Nennmass + 2'], [2, 'size.1', 'Nennmass + 2'], [1, 'pos.0', '-16'], [1, 'pos.1', '0'], [2, 'pos.0', '16'], [2, 'pos.1', '0']]);
  edit('riser', 'Aufsatz auf der Platte', 'Sockel', h, h + 6, 'Der Sockel wächst nach oben ab Z=0. Der Aufsatz sitzt bündig darauf und bleibt 14 mm hoch.',
    t => [box([80, 40, t], [0, 0, t / 2]), box([28, 16, 14], [0, 0, t + 7])],
    [[0, 'size.2'], [0, 'pos.2', 'Sockel / 2'], [1, 'pos.2', 'Sockel + 7']]);
  edit('channel', 'Nut mit konstantem Spiel', 'Schieber', 12 + n, 18 + n,
    'Die mittige Nut in X braucht je Seite 1 mm Spiel zum Schieber. Der Schieber selbst gehört nicht ins Modell.',
    w => [plate, box([84, w + 2, 8], [0, 0, h - 2], false)], [[1, 'size.1', 'Schieber + 2'], [1, 'pos.1', '0']]);
}

function diagnoses(add, n) {
  const d = 6 + n, h = 10 + n;
  const plate = box([80, 40, h], [0, 0, h / 2]);
  const through = (x, diameter = d) => round(diameter, h + 4, [x, 0, h / 2], false);
  const pair = [plate, through(-20), through(20)];
  const pattern = `Platte 80 × 40 × ${h}, zwei Durchgangsbohrungen Ø${d}, X=±20, Y=0`;
  const inspect = (id, label, spec, parts, index, error) => {
    const start = [...parts];
    if (error) start[index] = error;
    add('Fehlerdiagnose', id, label, spec, parts, { start, repair: error ? index : null });
  };
  inspect('offset', 'Lochbild prüfen', pattern, pair, 2, through(20 - n));
  inspect('diameter', 'Passmaß prüfen', pattern, pair, 1, through(-20, d + 2));
  inspect('breakthrough', 'Durchgänge prüfen', pattern, pair, 2, round(d, h, [20, 0, h / 2 + 2], false));
  inspect('thickness', 'Plattendicke prüfen', pattern, pair, 0, box([80, 40, h - 2], [0, 0, h / 2 - 1]));
  inspect('pocket', 'Taschentiefe prüfen', `Platte 80 × 40 × ${h}, oben mittige Rechtecktasche 30 × 20 mit 3 mm Boden`,
    [plate, box([30, 20, h], [0, 0, h / 2 + 3], false)], 1, box([30, 20, h], [0, 0, h / 2 + 5], false));
  inspect('boss', 'Zentrierbund prüfen', `Platte 80 × 40 × ${h}, oben mittiger zylindrischer Bund Ø24, Höhe 8`,
    [plate, round(24, 8, [0, 0, h + 4])], 1, round(24, 8, [0, n, h + 4]));
  inspect('reverse', 'Senkseite prüfen', `Platte 80 × 40 × ${h}, mittig Ø${d} durch, oben koaxiale Zylindersenkung Ø16 und 4 tief`,
    [plate, through(0), round(16, 6, [0, 0, h - 1], false)], 2, round(16, 6, [0, 0, 1], false));
  inspect('intact', 'Lochbild freigeben', pattern, pair);
}

export function designTasks(seed, brief) {
  if (!Number.isSafeInteger(seed) || seed < 1 || !['precise', 'user', 'goal'].includes(brief))
    throw Error('Ungültige Variante oder Aufgabenstellung.');
  const tasks = [];
  function add(category, key, label, spec, parts, options = {}) {
    const repair = 'repair' in options;
    const goal = repair ? 'Prüfe das Werkstück anhand der Sollmaße. Korrigiere nur vorhandene Abweichungen. ' :
      options.parameter ? 'Überarbeite das vorhandene Werkstück. ' : 'Erstelle ein einziges natives CAD-Teil. ';
    const placement = options.parameter ? 'Alle übrigen Maße und Lagen bleiben erhalten.' :
      'Maße in mm in X × Y × Z, in XY zentriert mit Unterseite Z=0, soweit nicht anders angegeben.';
    const describe = part => (part.solid ? 'Material' : 'Abzug') +
      (part.type === 'box' ? ' Quader ' : ' Zylinder ') + part.size.join(' × ') +
      ' um (' + part.pos.join(', ') + ')' + (part.rot?.some(Boolean) ? ' Drehung ' + part.rot.join('/') + '°' : '');
    const guide = options.parameter
      ? 'Bindungen in Quellenreihenfolge (ab 1) ' + options.parameter.fields.map(([i, field, formula]) =>
        (i + 1) + '.' + field + ' = ' + (formula ?? options.parameter.name)).join(', ')
      : repair ? 'Prüfe die Quellen einzeln anhand der Weltkoordinaten, auch Höhen und Durchbrüche. Ändere nur abweichende Quellen.'
      : 'Möglicher Aufbau mit Mittelpunkten in Weltkoordinaten · ' + parts.map(describe).join(' · ');
    const help = brief === 'precise' ? ' ' + guide :
      brief === 'user' ? ' Ich möchte das Teil anschließend weiterbearbeiten.' : '';
    const keep = options.start ? ' Erhalte Teil und Quellen mit ihren Kennungen.' : '';
    const diagnosis = repair ? ' Falls alles stimmt, antworte ausschließlich mit „IN ORDNUNG“ ohne Modelländerung.' : '';
    tasks.push({
      id: 'design-' + key, label, category, check: 'design', seed, brief, seconds: 120, requests: 4,
      prompt: goal + spec + '. ' + placement + keep + diagnosis + help,
      parts, ...options,
    });
  }
  const n = 1 + ((seed - 1) % 6);
  creations(add, n);
  changes(add, n);
  diagnoses(add, n);
  return tasks;
}

function definition(root, parameter, complete) {
  const { name, fields, start, end } = parameter;
  const data = createCadProjectParameters();
  data.parameters.push({ id: name, name, value: complete ? end : start });
  for (const [i, field, formula] of complete ? fields : fields.slice(0, 1)) {
    const id = 'dim' + data.bindings.length;
    if (formula) data.parameters.push({ id, name: id, value: formula });
    data.bindings.push({
      id: 'bind-' + id, parameterId: formula ? id : name, field,
      target: { rootId: root.id, path: [root.children[i].id] },
    });
  }
  return data;
}

function reference(task, root) {
  if (task.parameter)
    return [{ op: 'parameter', action: 'put', data: definition(root, task.parameter, true) },
      { op: 'parameter', action: 'update' }];
  if (!task.start) return build(task.parts);
  if (task.repair === null) return [];
  const i = task.repair;
  const a = task.start[i], b = task.parts[i];
  const target = { rootId: root.id, path: [root.children[i].id] };
  const commands = [];
  if (a.size.some((v, k) => v !== b.size[k]))
    commands.push({ op: 'update', target, set: { size: b.size, sizeAnchor: 'center' } });
  if (a.pos.some((v, k) => v !== b.pos[k]))
    commands.push({ op: 'transform', target, translate: b.pos.map((v, k) => v - a.pos[k]), space: 'world' });
  return commands;
}

// Equal bounding boxes and volume alone admit misplaced holes and mirrored parts.
// Compare both solids with their native common volume in world coordinates.
async function verify(cad, expected, checks, prefix = '') {
  const { nodes } = cad.snapshot();
  const [node] = nodes;
  const scene = await cad.describe();
  const actual = scene.objects.find(o => o.id === node?.id);
  const valid = nodes.length === 1 && node.kind === 'cad' && actual?.solids === 1 && !actual.hidden &&
    !node.hidden && !node.suppressed && node.solid;
  checks.push({ label: prefix + 'Ein sichtbarer nativer Volumenkörper', passed: !!valid });
  if (!valid) return;


  const undo = cad.state().undo;
  try {
    const { aliases } = await cad.execute(batch(build(expected, 'Prüfkörper')));
    const target = cad.snapshot().nodes.find(n => n.id === aliases.body);
    const common = await cad.query('collision', { leftId: node.id, rightId: target.id });
    const deviation = Math.abs(actual.volume - common.volume) + Math.abs(target.stats.volume - common.volume);
    checks.push({ label: prefix + 'Materialvolumen in mm³', passed: Math.abs(actual.volume - target.stats.volume) < 0.01,
      actual: actual.volume, expected: target.stats.volume });
    checks.push({ label: prefix + 'Abweichendes Material in mm³', passed: deviation < 0.02, actual: deviation });
  } finally {
    while (cad.state().undo > undo) cad.undo();
  }
}

async function probe(cad, task, checks) {
  const { name, end, probe, expected } = task.parameter;
  const data = cad.snapshot().projectParameters;
  const master = data?.parameters.find(p => p.name === name);
  const valid = master?.value === end && !cadProjectParameterProblems(cad.snapshot()).length;
  checks.push({ label: 'Steuermaß ' + name + ' und gültige Bindungen', passed: valid, actual: master?.value });
  if (!valid) return;
  master.value = probe;

  const undo = cad.state().undo;
  try {
    cad.apply(await cad.previewProjectParameters(data));
    await verify(cad, expected, checks, `Probe ${name} = ${probe} mm · `);
  } catch (error) {
    checks.push({ label: 'Probeänderung ausführbar', passed: false, actual: error.message });
  } finally {
    while (cad.state().undo > undo) cad.undo();
  }
}

export async function runDesign(task, runtime) {
  const { signal } = runtime;
  signal.throwIfAborted();
  const cad = runtime.createController();
  const cancel = () => cad.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  const checks = [];
  const result = { checks, input: { prompts: [task.prompt] } };
  try {
    if (task.start) {
      await cad.execute(batch(build(task.start)));
      if (task.parameter) cad.apply(await cad.previewProjectParameters(definition(cad.snapshot().nodes[0], task.parameter, false)));
      await showLabProject(runtime, cad, { role: 'start' });
    }
    const before = cad.serialize(), undo = cad.state().undo;
    const [root] = cad.snapshot().nodes;
    const commands = () => reference(task, root);
    if (task.repair === null) await showLabProject(runtime, cad);
    else await showLabProposal(runtime, cad, () => task.parameter ?
      cad.previewProjectParameters(definition(root, task.parameter, true)) : cad.preview(batch(commands())));
    if (runtime.previewOnly) return result;
    signal.throwIfAborted();
    const scene = await cad.describe();
    const access = createCadAutomationAccess({ controller: cad, getScene: () => scene });
    const outcome = await runCadAIRequest({
      input: { prompt: task.prompt, modelChecks: false }, access, visualReview: false, maxCorrections: 1,
      benchmark: runtime.benchmark, isCurrent: () => !signal.aborted,
      generate: runtime.generate ?? (async () => task.repair === null ? { message: 'IN ORDNUNG' } :
        { revision: scene.revision, commands: commands() }),
    });

    const preserved = cad.serialize() === before;
    checks.push({ label: 'Vorschau erhält den bestätigten Stand', passed: preserved });
    runtime.benchmark?.recordProgramCheck('Vorschau erhält den bestätigten Stand', preserved);
    if (task.repair === null) {
      const passed = !outcome.proposal && /^IN ORDNUNG[.!]?$/i.test(outcome.message?.trim() ?? '') && preserved;
      checks.push({ label: 'Intaktes Modell erkannt und ohne Eingriff freigegeben', passed });
    } else {
      if (!outcome.proposal) {
        checks.push({ label: 'Native Vorschau erstellt', passed: false });
        return result;
      }
      await access.apply(outcome.proposal);
      runtime.benchmark?.recordApplied(outcome.proposal);
    }
    signal.throwIfAborted();
    await showLabProject(runtime, cad, { role: 'result' });
    if (root) {
      const current = cad.snapshot().nodes.find(n => n.id === root.id);
      checks.push({ label: 'Ursprüngliches Teil und alle Quellen erhalten',
        passed: !!current && current.children?.length === root.children.length &&
          root.children.every(source => current.children.some(c => c.id === source.id)) });
    }
    await verify(cad, task.parts, checks);
    if (task.parameter) await probe(cad, task, checks);
    signal.throwIfAborted();
    while (cad.state().undo > undo) cad.undo();
    const restored = cad.serialize() === before;
    checks.push({ label: 'Ausgangszustand wiederhergestellt', passed: restored });
    runtime.benchmark?.recordProgramCheck('Ausgangszustand wiederhergestellt', restored);
    return result;
  } finally {
    signal.removeEventListener('abort', cancel);
    cad.dispose();
  }
}

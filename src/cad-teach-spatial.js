import { planMotionProgram } from './cad-motion-path.js';
import { cadPoint } from './cad-affine.js';

// The lab cell is defined for the original rail-mounted R6 with its first pivot at Z385.
export function r6HeightOffset(project) {
  const axis = project.joints.joints.find(j => j.id === 'A1');
  const base = project.nodes.find(n => n.id === axis?.parentId);
  return base ? cadPoint(base.transform, axis.parentFrame.slice(12, 15))[2] - 385 : 0;
}
export function r6CellAtBase(project, spatial) {
  const offset = r6HeightOffset(project);
  if (!offset) return spatial;
  const local = structuredClone(spatial);
  for (const item of [...local.zones, ...Object.values(local.cell.grips)]) item.center[2] += offset;
  return local;
}
const arm = Array.from({ length: 6 }, (_, i) => 'A' + (i + 1));
const num = (v) => v.toLocaleString('de-DE', { maximumFractionDigits: 5 });
const messages = {
  envelopeBlocked: 'Hüllabstand nicht frei',
  jointLimit: 'Achsgrenze überschritten',
  stepLimit: 'Zu viele Schritte',
  noPathFound: 'Keine Route gefunden. Zwischenziele oder Sperrräume prüfen.',
  unresolved: 'Abstand nicht sicher nachweisbar.',
};

export function mountSpatialTab({ body, project, fields, accept, check, el, row, input, label, btn }) {
  const all = project.joints.joints.filter((j) => j.kind !== 'fixed');
  const byId = new Map(all.map((j) => [j.id, j]));
  const r6 = arm.every((id) => byId.has(id));
  const toolZ = r6 ? 1060 + r6HeightOffset(project) : 0;
  const followers = new Set([
    ...(project.joints.gears ?? []).map((g) => g.jointB),
    ...(project.joints.drives ?? []).map((d) => d.linear),
  ]);
  const defaults = r6
    ? arm
    : all
        .map((j) => j.id)
        .filter((id) => !followers.has(id))
        .slice(0, 12);
  const state = (fields.space ??= {
    axisText: defaults.join(' '),
    goals: Object.create(null),
    stops: [],
    gap: 5,
    zones: [],
    obstacles: [],
    pairs: r6 ? 'A1 A6, A2 A6, A1 A5' : '',
  });
  const panel = el('div', 'ct-path'),
    result = el('div', 'ct-path-result'),
    coords = el('div'),
    walls = el('div');
  let pending;
  function clear() {
    pending?.abort();
    result.replaceChildren();
  }
  panel.addEventListener('input', clear);
  const edit = (obj, key, type = 'number') => {
    const n = input(obj[key], type, () => {});
    n.oninput = () => {
      obj[key] = n.value;
    };
    return n;
  };
  const ids = () => state.axisText.trim().split(/\s+/).filter(Boolean);
  const axes = edit(state, 'axisText', 'text');
  axes.onchange = () => {
    clear();
    draw();
  };
  const add = btn('+ Zwischenziel', () => {
    state.stops.push(Object.create(null));
    draw();
    clear();
  });
  function draw() {
    coords.replaceChildren();
    for (const [i, target] of [...state.stops, state.goals].entries()) {
      const end = target === state.goals;
      const title = row(el('strong', '', end ? 'Zielposition' : 'Zwischenziel ' + (i + 1)));
      if (!end)
        title.append(
          btn(
            '×',
            () => {
              state.stops.splice(i, 1);
              draw();
              clear();
            },
            '',
            'Zwischenziel entfernen',
          ),
        );
      coords.append(title);
      for (const id of ids().slice(0, 12)) {
        const j = byId.get(id);
        if (!j) {
          coords.append(el('div', 'ct-error', 'Unbekannte Achse · ' + id));
          continue;
        }
        target[id] ??= j.value;
        const value = edit(target, id);
        value.dataset.armAxis = id;
        value.min = j.limits.min;
        value.max = j.limits.max;
        value.setAttribute('aria-label', id + ' Ziel');
        coords.append(
          row(
            el('span', 'ct-axis', id),
            value,
            el('small', '', num(j.limits.min) + ' … ' + num(j.limits.max) + (j.kind === 'prismatic' ? ' mm' : '°')),
          ),
        );
      }
    }
    add.disabled = state.stops.length >= 6;
  }
  const list = el('select');
  list.add(new Option('Festes Teil auswählen', ''));
  for (const n of project.nodes) list.add(new Option(n.name || n.id, n.id));
  function drawWalls() {
    walls.replaceChildren();
    for (const [i, id] of state.obstacles.entries())
      walls.append(
        row(
          el('span', '', project.nodes.find((n) => n.id === id).name),
          btn(
            '×',
            () => {
              state.obstacles.splice(i, 1);
              drawWalls();
              clear();
            },
            '',
            'Teil entfernen',
          ),
        ),
      );
    for (const [i, z] of state.zones.entries()) {
      const v = row(
        el('strong', '', 'Sperrraum ' + (i + 1) + ' · mm'),
        btn(
          '×',
          () => {
            state.zones.splice(i, 1);
            drawWalls();
            clear();
          },
          '',
          'Sperrraum entfernen',
        ),
      );
      walls.append(v);
      for (const key of ['center', 'size'])
        walls.append(
          row(...['X', 'Y', 'Z'].map((a, k) => label((key === 'center' ? 'Mitte ' : 'Größe ') + a, edit(z[key], k)))),
        );
    }
  }
  const pairs = edit(state, 'pairs', 'text');
  const gap = edit(state, 'gap');
  gap.min = '0.000001';
  function format(q) {
    return q.map(num).join('  ·  ');
  }
  async function calculate(auto) {
    clear();
    check();
    const invalid = [...panel.querySelectorAll('input[type=number]')].find(
      (n) => !Number.isFinite(n.valueAsNumber) || !n.validity.valid,
    );
    if (invalid) {
      invalid.focus();
      result.append(el('div', 'ct-error', 'Wert oder Gelenkgrenze prüfen.'));
      return;
    }
    const keys = ids(),
      target = (t) => keys.map((id) => Number(t[id])),
      goal = target(state.goals),
      stops = state.stops.map(target);
    const options = {
      axes: keys,
      goal,
      clearance: Number(state.gap),
      maxSteps: 64,
      zones: state.zones.map((z) => ({ center: z.center.map(Number), size: z.size.map(Number) })),
      obstacles: [...state.obstacles],
      selfPairs: state.pairs
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => p.split(/\s+/)),
      ...(auto ? { stops } : { points: [...stops, goal] }),
    };
    if (!stops.length && keys.every((id, i) => goal[i] === byId.get(id)?.value)) {
      result.append(el('div', 'ct-error', 'Ein Ziel außerhalb der Startstellung wählen.'));
      return;
    }
    const task = (pending = new AbortController());
    result.textContent = 'Raumbahn wird geprüft …';
    result.scrollIntoView({ block: 'nearest' });
    try {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const { report, draft, programSeconds } = await planMotionProgram(project, options, task.signal);
      if (task.signal.aborted || !panel.isConnected) return;
      check();
      result.replaceChildren();
      if (!draft) {
        const detail = [
          messages[report.status] ?? report.status,
          report.step && 'Schritt ' + report.step,
          report.endpoint === 'start' ? 'Start' : report.endpoint === 'goal' ? 'Ziel' : '',
          report.pair?.map((id) => project.nodes.find((n) => n.id === id)?.name ?? id).join(' / '),
          report.at != null && !report.endpoint && num(report.at * 100) + ' %',
        ].filter(Boolean);
        result.append(el('div', 'ct-error', detail.join(' · ')));
        return;
      }
      const s = report.scope;
      const make = btn(
        'Als neuen Entwurf öffnen',
        () => {
          check();
          accept(draft);
        },
        'ct-primary',
      );
      make.dataset.pathAccept = '';
      result.append(
        el('strong', 'ct-coords', 'Geprüfte Hüllen frei · ' + report.points.length + ' Schritte'),
        el(
          'div',
          '',
          s.movingBodies + ' bewegte Teile · ' + s.obstacles + ' Hindernisse · ' + s.selfPairs + ' Eigenpaare',
        ),
        el(
          'div',
          '',
          'Abstand ≥ ' + String(report.clearance).replace('.', ',') + ' mm · Programm ' + num(programSeconds) + ' s',
        ),
        row(make),
        el('small', '', keys.join('  ·  ')),
      );
      for (const [i, q] of report.points.entries()) result.append(el('div', 'ct-coords', i + 1 + '.  ' + format(q)));
    } catch (e) {
      if (!task.signal.aborted) result.replaceChildren(el('div', 'ct-error', e.message));
    } finally {
      if (!task.signal.aborted && panel.isConnected) result.scrollIntoView({ block: 'nearest' });
    }
  }
  function toolPanel() {
    const section = el('details');
    section.append(el('summary', '', 'Werkzeugposition · inverse Kinematik'));
    const target = (state.tool ??= {
      home: r6 ? [875, 100, toolZ] : [0, 0, 0],
      position: r6 ? [875, 100, toolZ] : [0, 0, 0],
      rotation: [0, 0, 0],
    });
    for (const [key, title] of [
      ['home', 'Werkzeugpunkt im gespeicherten Stand · mm'],
      ['position', 'Ziel in Weltkoordinaten · mm'],
      ['rotation', 'Drehung ab Ausgangslage · XYZ in °'],
    ])
      section.append(el('small', '', title), row(...['X', 'Y', 'Z'].map((a, i) => label(a, edit(target[key], i)))));
    section.append(
      btn('Gelenkziele bestimmen', async () => {
        clear();
        check();
        const keys = ids();
        const { planJointPath } = await import('./cad-joint-path.js');
        const report = await planJointPath(project, {
          axes: keys,
          obstacles: [],
          toolTarget: {
            axis: keys.at(-1),
            home: target.home.map(Number),
            position: target.position.map(Number),
            rotation: target.rotation.map(Number),
            seed: keys.map((id) => Number(state.goals[id])),
          },
        });
        if (!panel.isConnected) return;
        if (report.status !== 'pose') {
          result.textContent = 'Keine Zielpose gefunden. Startwinkel ändern.';
          return;
        }
        keys.forEach((id, i) => {
          state.goals[id] = report.q[i];
        });
        draw();
        result.textContent = 'Gelenkziele eingetragen. Bahn und Abstand noch prüfen.';
      }),
    );
    return section;
  }
  function workflowPanel() {
    const section = el('details'),
      choice = el('select'),
      line = input('', 'text', () => {}),
      info = el('div', 'ct-muted');
    section.append(el('summary', '', 'ATLAS R6 · Werkstücktransport'));
    choice.add(new Option('Messöffnung', '0'));
    choice.add(new Option('Blockierte Zelle', '1'));
    choice.add(new Option('9 · Härten und Prüfen', '2'));
    choice.add(new Option('10 · Gekoppelte Platzwechsel', '3'));
    line.placeholder = 'Teil>Ziel@Griff';
    let task;
    async function select() {
      clear();
      const { cellTasks } = await import('./cad-lab-cell.js');
      const { expertCells } = await import('./cad-lab-cell-expert.js');
      task = [...cellTasks(), ...expertCells()][Number(choice.value)];
      task = { ...task, spatial: r6CellAtBase(project, task.spatial) };
      const { parts, stations } = task.spatial.cell;
      info.textContent =
        task.prompt +
        ' ' +
        Object.entries(parts)
          .map(
            ([id, p]) =>
              id +
              ' von ' +
              p.from +
              (p.work ?? [])
                .map((w) => ' → ' + w.station + ' [' + w.min + '–' + w.max + ' s' + (w.turn ? ', 90°' : '') + ']')
                .join('') +
              ' nach ' +
              p.to +
              ' (' +
              (p.grips?.join('/') ?? 'alle Griffe') +
              ')',
          )
          .join(' · ') +
        '. Plätze und Griffe ' +
        Object.entries(stations)
          .map(([k, s]) => k + ' (' + Object.values(s.poses)[0][0] + '°) ' + Object.keys(s.poses).join('/'))
          .join(', ') +
        (task.spatial.cell.exactRoute
          ? '. A6 in Grad N 0, D –90, U 90, R 180. Transport 2,6 s plus Schwenkzeit. Leerfahrt mit synchronen Achsen, 45°/s.'
          : '.') +
        ' Grenze ' +
        task.spatial.maxSeconds +
        ' s.';
      line.value = '';
    }
    choice.onchange = select;
    section.ontoggle = () => {
      if (section.open && !task) void select();
    };
    section.append(
      choice,
      info,
      label('Transporte mit Leerzeichen trennen', line),
      el(
        'small',
        '',
        'Simulation ab Nullstellung. Virtuelle Werkstücke und feste Prüfstationen, zusätzlich ausgewählte Hindernisse. Keine Maschinensteuerung.',
      ),
      btn('Ablauf prüfen', async () => {
        clear();
        check();
        if (!task || arm.some((k) => byId.get(k).value !== 0)) throw Error('R6 aus der Nullstellung prüfen.');
        const steps = line.value.trim().split(/\s+/);
        if (!line.value.trim() || steps.length > task.maxMoves)
          throw Error('1 bis ' + task.maxMoves + ' Transporte eingeben.');
        const job = (pending = new AbortController());
        const { planJointPath } = await import('./cad-joint-path.js');
        const { cellReasons } = await import('./cad-lab-cell.js');
        const r = await planJointPath(
          project,
          {
            ...task.spatial,
            transfers: steps,
            clearance: Math.max(Number(state.gap), 5),
            obstacles: [...state.obstacles],
            zones: [
              ...task.spatial.zones,
              ...state.zones.map((z) => ({ center: z.center.map(Number), size: z.size.map(Number) })),
            ],
          },
          job.signal,
        );
        if (job.signal.aborted || !panel.isConnected) return;
        check();
        result.append(
          el(
            'strong',
            r.status === 'clear' ? 'ct-coords' : 'ct-error',
            [
              cellReasons[r.status] ?? r.status,
              r.step && r.status !== 'clear' && 'Transport ' + r.step,
              r.action,
              r.id,
              r.from,
              r.elapsed != null && num(r.elapsed) + ' s > ' + r.latest + ' s',
              r.pair?.join(' / '),
              num(r.seconds) + ' s',
            ]
              .filter(Boolean)
              .join(' · '),
          ),
        );
        for (const leg of r.legs) {
          const d = el('details');
          d.append(
            el(
              'summary',
              '',
              leg.action + ' · ' + num(leg.seconds) + ' s' + (leg.wait ? ' + ' + num(leg.wait) + ' s warten' : ''),
            ),
          );
          for (const q of leg.points) d.append(el('div', 'ct-coords', format(q)));
          result.append(d);
        }
        result.scrollIntoView({ block: 'nearest' });
      }),
    );
    return section;
  }
  draw();
  drawWalls();
  panel.append(
    el('strong', '', 'Raumbahn · Gelenkkoordinaten'),
    el('div', 'ct-muted', 'Absolute Ziele ab gespeicherter Stellung. Gekoppelte Antriebe folgen automatisch.'),
    label('Antriebsachsen mit Leerzeichen', axes),
    toolPanel(),
    coords,
    add,
    el('h4', '', 'Abstand und Hindernisse'),
    label('Mindestabstand in mm', gap),
    label('Eigenpaare · z. B. A1 A6, A2 A6', pairs),
    row(
      list,
      btn('+ Teil', () => {
        if (list.value && !state.obstacles.includes(list.value)) {
          state.obstacles.push(list.value);
          drawWalls();
          clear();
        }
      }),
    ),
    walls,
    btn('+ Sperrraum', () => {
      state.zones.push({ center: ['', '', ''], size: ['', '', ''] });
      drawWalls();
      clear();
    }),
    el(
      'div',
      'ct-muted',
      'Nur gewählte feste Teile, Sperrräume und Eigenpaare. Starre Hüllquader, ohne Kabel und Kräfte. Keine Maschinenfreigabe.',
    ),
    row(
      btn('Bahn berechnen', () => calculate(true), 'ct-primary'),
      btn('Nur prüfen', () => calculate(false)),
    ),
    ...(r6 ? [workflowPanel()] : []),
    result,
  );
  body.append(panel);
  return clear;
}

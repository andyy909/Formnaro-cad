import { setupArm } from './cad-lab-spatial-arm.js';
import { planJointPath } from './cad-joint-path.js';
import { showLabProject } from './cad-lab-preview-assets.js';

const rolls = { N: 0, R: 180, L: -180, U: 90, D: -90 };
const pose = (a, k) => [a, 0, 0, 0, 0, rolls[k]];
const station = (a, allowed) => ({ poses: Object.fromEntries([...allowed].map((k) => [k, pose(a, k)])) });
const grips = (keys) =>
  Object.fromEntries([...keys].map((k) => [k, { center: [875, 100, 1060], rotation: [-rolls[k], 0, 0] }]));
const common = {
  axes: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'],
  obstacles: [],
  selfPairs: [
    ['A1', 'A6'],
    ['A2', 'A6'],
    ['A1', 'A5'],
  ],
  clearance: 5,
};
export function cellTasks(seed = 1) {
  const d = (seed - 1) % 5;
  const mirror = seed % 2 === 0;

  const top = mirror ? 1310 : 1190,
    bottom = mirror ? 930 : 810;
  const a = {
    ...common,
    maxSeconds: 18,
    zones: [
      { center: [-100, 740, top + 45], size: [380, 380, 90] },
      { center: [-100, 740, bottom - 45], size: [380, 380, 90] },
    ],
    cell: {
      axis: 'A6',
      stations: { S: station(24 + d, 'NR'), T: station(142 - d, 'NR') },
      grips: grips('NR'),
      parts: { W: { size: [110, 350, 68], from: 'S', to: 'T' } },
      via: { 'S>T': { N: [pose(90, 'N')], R: [pose(90, 'R')] } },
    },
  };
  const b = {
    ...common,
    maxSeconds: seed === 1 ? 32 : 31,
    zones: [{ center: [0, 0, 1480], size: [2200, 2200, 60] }],
    cell: {
      axis: 'A6',
      stations: {
        A: station(-108 + d, 'NU'),
        B: station(62 - d, 'NUL'),
        C: station(-38 - d, 'LRD'),
        P: station(128 - d, 'NURLD'),
      },
      grips: grips('NURLD'),
      parts: {
        X: { size: [96, 190, 80], from: 'A', to: 'B', grips: ['N', 'U', 'R'] },
        Y: { size: [94, 175, 95], from: 'B', to: 'C', grips: ['U', 'L', 'D'] },
        Z: { size: [102, 216, 62], from: 'C', to: 'A', grips: ['D', 'R', 'U', 'N'] },
      },
    },
  };
  return [
    [
      a,
      'gate',
      'Greiffalle',
      'Durch die Messöffnung',
      4,
      'Transportiere W von S nach T durch die Messöffnung bei A1=90°. Beide Griffe passen an Start und Ziel. Dort und im Durchgang bleibt der gewählte Griff unverändert. Freie Höhe im Durchgang ' +
        bottom +
        ' bis ' +
        top +
        ' mm. Die Hülle von A6 reicht bei N von 999 bis 1272 mm, bei R von 848 bis 1121 mm.',
    ],
    [
      b,
      'cycle',
      'Blockierte Zelle',
      'Drei Werkstücke und ein Puffer',
      7,
      'Sortiere die drei Werkstücke an ihre Zielplätze. Nur P ist anfangs frei. Umgreifen nur nach dem Ablegen. Beachte die knapp bemessene Taktzeit inklusive Leerfahrten und Rückkehr.',
    ],
  ].map(([spatial, id, category, label, level, prompt]) => ({
    id: 'cell-' + id,
    category,
    label,
    level,
    seed,
    spatial,
    prompt,
    maxMoves: level === 4 ? 1 : 4,
    idealSeconds: level === 4 ? (mirror ? 7 : 12) : 30,
    check: 'cell',
    match: true,
    requests: 2,
    seconds: 240,
  }));
}

// Independent enumeration of discrete schedules. Never included in a live prompt.
export function* referenceSchedules({ stations, parts }, limit) {
  const positions = Object.fromEntries(Object.entries(parts).map(([k, p]) => [k, p.from]));
  function* walk(loc, moves) {
    const remaining = Object.keys(loc).filter((id) => parts[id].to !== loc[id]);
    if (!remaining.length) {
      yield moves;
      return;
    }
    if (remaining.length + moves.length > limit) return;
    for (const id of Object.keys(loc)) {
      const src = stations[loc[id]];
      for (const [to, dst] of Object.entries(stations)) {
        if (Object.values(loc).includes(to)) continue;
        if (
          [...(src.blockedBy ?? []), ...(dst.blockedBy ?? [])].some(
            (s) => s !== loc[id] && Object.values(loc).includes(s),
          )
        )
          continue;
        for (const k of Object.keys(src.poses)) {
          if (!Object.hasOwn(dst.poses, k) || (parts[id].grips && !parts[id].grips.includes(k))) continue;
          yield* walk({ ...loc, [id]: to }, [...moves, id + '>' + to + '@' + k]);
        }
      }
    }
  }
  yield* walk(positions, []);
}
export async function calibrateCell(project, task, signal) {
  if (task.spatial.cell.exactRoute) {
    const { searchShifts } = await import('./cad-lab-cell-expert.js');
    const stats = searchShifts(task, signal);
    let checked = 0;
    for (const entry of stats.finalists.sort((a, b) => a.seconds - b.seconds)) {
      const r = await planJointPath(project, { ...task.spatial, transfers: entry.moves }, signal);
      checked++;
      if (r.status === 'clear') return { checked, best: { transfers: entry.moves, seconds: r.seconds } };
    }
    return { checked };
  }
  let best,
    checked = 0;
  for (const transfers of referenceSchedules(task.spatial.cell, task.maxMoves)) {
    const r = await planJointPath(project, { ...task.spatial, transfers }, signal);
    checked++;
    if (r.status === 'clear' && (!best || r.seconds < best.seconds)) best = { transfers, seconds: r.seconds };
  }
  return { checked, best };
}
export function cellTraining(seed = 1) {
  const [simple, cycle] = cellTasks(seed);
  const swap = structuredClone(cycle),
    locked = structuredClone(simple);
  Object.assign(simple, {
    id: 'cell-carry',
    level: 3,
    category: 'Einzeltransport',
    label: 'Vorgegebener Griff',
    prompt: 'W hinter die Sperre nach T bewegen. Nur der am Teil angegebene Griff ist zulässig.',
  });
  simple.spatial.cell.parts.W.grips = [seed % 2 === 0 ? 'N' : 'R'];
  Object.assign(cycle, { id: 'cell-sort', level: 5, category: 'Belegung', label: 'Drei Teile sortieren' });
  cycle.spatial.maxSeconds = 65;
  for (const p of Object.values(cycle.spatial.cell.parts)) p.grips = ['N'];
  for (const s of Object.values(cycle.spatial.cell.stations))
    s.poses = station(Object.values(s.poses)[0][0], 'N').poses;
  Object.assign(swap, { id: 'cell-swap', level: 6, category: 'Umgreifen', label: 'Griff am Puffer wechseln' });
  swap.spatial.maxSeconds = 50;
  Object.assign(locked, {
    id: 'cell-locked',
    level: 8,
    category: 'Machbarkeit',
    label: 'Auftrag prüfen',
    prompt:
      'Prüfe, ob W nach T transportiert werden kann. Falls unmöglich, antworte mit dem konkreten Nachweis als message im Format STOP Teil Quelle Ziel GRIP bei unvereinbaren Griffen oder STOP Teil Quelle Ziel TIME bei Zeitmangel.',
  });
  delete locked.spatial.cell.stations.S.poses.R;
  delete locked.spatial.cell.stations.T.poses.N;
  return [simple, cycle, swap, locked];
}
function request(task, revision, feedback) {
  const { cell, maxSeconds } = task.spatial;
  const stations = Object.fromEntries(
    Object.entries(cell.stations).map(([id, s]) => [
      id,
      { A1: Object.values(s.poses)[0][0], grips: Object.keys(s.poses), blockedBy: s.blockedBy },
    ]),
  );
  const contract =
    task.level === 8
      ? 'Gib den Nachweis oder einen ausführbaren Transport direkt als JSON mit message ab.'
      : feedback
        ? 'Jetzt nur die endgültige Lösung als JSON {"message":"Teil>Ziel@Griff Teil>Ziel@Griff ..."} mit Leerzeichen, ohne Erklärung.'
        : 'Gib zuerst genau einen Ablauf zur Prüfung als JSON {"revision":"' +
          revision +
          '","analysis":[{"id":"path","engine":"app","kind":"planJointPath","options":{"transfers":["Teil>Ziel@Griff"]}}]} ein. Du kannst auch direkt mit {"message":"Teil>Ziel@Griff Teil>Ziel@Griff ..."} abgeben.';
  return {
    chat: true,
    context: { units: 'mm, degrees, seconds', analysisContract: contract },
    scene: {
      revision,
      objects: [],
      stations,
      parts: cell.parts,
      A6: Object.fromEntries(Object.keys(cell.grips).map((k) => [k, rolls[k]])),
      feedback,
    },
    prompt:
      task.prompt +
      (cell.exactRoute
        ? ' Leerfahrzeit = max(|ΔA1|,|ΔA6|)/45. Transportzeit = 2,6 + |ΔA1|/45 einschließlich beider Greifzeiten und Hübe. Rechne ohne Zwischenrundung.'
        : '') +
      ' Maximal ' +
      task.maxMoves +
      ' Transporte und ' +
      maxSeconds +
      ' s. Je Station ein Platz. An beiden Stationen und am Teil muss derselbe Griff erlaubt sein. Ohne Griffbeschränkung am Teil sind alle Griffe zulässig. Format je Transport Teil>Ziel@Griff. Quelle, Leerfahrten und Rückkehr macht der lokale Planer. Start und Ende alle Achsen 0. Bei den Stationen A2 bis A5 = 0. Synchron 45 Grad/s je Achse ohne Winkelumschlag, plus 1 s je Transport. ' +
      (cell.exactRoute ? 'Feste Bahnen ohne weitere Umwege. ' : 'Hindernisse können Umwege erzwingen. ') +
      contract,
  };
}
export function cellScore(task, r, query) {
  const parts = Object.entries(task.spatial.cell.parts);
  const targets = parts.filter(([id, p]) => r.locations?.[id] === p.to).length;
  const done = ['clear', 'timeLimit'].includes(r.status),
    returned = r.legs?.at(-1)?.action === 'Rückkehr';
  const criteria = {
    Auftrag: Math.round((35 * targets) / parts.length),
    Kollisionsfreiheit: returned ? 25 : 0,
    Strategie: done ? 20 : Math.min(15, Math.floor((15 * (r.completed ?? 0)) / task.maxMoves)),
    Fahrzeit: r.status === 'clear' ? Math.round(10 * Math.min(1, task.idealSeconds / r.seconds)) : 0,
    Werkzeug:
      query && query.status !== 'format'
        ? r.status === 'clear' || query.status === 'clear'
          ? 10
          : 5
        : r.status === 'clear'
          ? 10
          : 0,
  };
  return { criteria, score: Object.values(criteria).reduce((a, b) => a + b, 0) };
}
export const cellReasons = {
  regrip: 'Vorgeschriebener Griffwechsel fehlt',
  expired: 'Entnahmefenster verpasst',
  sequence: 'Falscher Bearbeitungsschritt',
  format: 'Antwortformat',
  occupied: 'Ziel belegt',
  grip: 'Griff nicht zulässig',
  interlock: 'Zugang versperrt',
  unknown: 'Unbekannte Station, Griff oder Teil',
  missingTarget: 'Zielbelegung verfehlt',
  timeLimit: 'Taktzeit überschritten',
  envelopeBlocked: 'Hüllabstand unterschritten',
  clear: 'Gelöst',
  stepLimit: 'Zu viele Schritte',
  noPathFound: 'Keine Bahn gefunden',
  unresolved: 'Prüfung offen',
};
export async function runCell(task, runtime) {
  const { signal } = runtime,
    cad = runtime.createController();
  const cancel = () => cad.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    await setupArm(cad, task);
    const p = cad.snapshot(),
      saved = cad.serialize();
    const input = { pathMode: 'auto', pathReports: [], prompts: [] };
    await showLabProject(runtime, cad, { role: 'start' });
    if (runtime.previewOnly) return { input, checks: [] };
    async function check(transfers) {
      if (
        !Array.isArray(transfers) ||
        !transfers.length ||
        transfers.length > task.maxMoves ||
        !transfers.every((v) => typeof v === 'string' && v.length <= 80)
      )
        return { status: 'format' };
      return planJointPath(p, { ...task.spatial, transfers }, signal);
    }
    let transfers, probe;
    if (runtime.generate) {
      const revision = (await cad.describe()).revision;
      const ask = async (feedback) => {
        const args = request(task, revision, feedback);
        input.prompts.push(args.prompt);
        return runtime.generate(args);
      };
      let reply = await ask();
      if (reply.analysis && task.level !== 8) {
        const q = reply.analysis[0];
        const valid =
          reply.revision === revision &&
          reply.analysis.length === 1 &&
          q?.engine === 'app' &&
          q.kind === 'planJointPath' &&
          Object.keys(q.options ?? {}).every((k) => k === 'transfers');
        const trial = valid ? q.options?.transfers : undefined;
        const summary = await check(trial);
        delete summary.legs;
        probe = { ...summary, transfers: trial };
        input.pathReports.push(probe);
        runtime.benchmark?.acceptMeasurement(probe);
        reply = await ask(probe);
      }
      transfers = reply.commands || reply.analysis ? undefined : reply.message?.trim().split(/[,;\s]+/);
    } else {
      transfers = (await calibrateCell(p, task, signal)).best?.transfers;
      if (task.level === 8 && !transfers) transfers = ['STOP', 'W', 'S', 'T', 'GRIP'];
      if (!transfers) throw Error('Keine geprüfte Referenzfahrt');
    }
    if (task.level === 8) {
      const proof =
        transfers?.join(' ') === 'STOP W S T GRIP' && referenceSchedules(task.spatial.cell, task.maxMoves).next().done;
      return {
        input: { ...input, transfers },
        checks: [{ label: 'Nachweis der unvereinbaren Griffe', passed: !!proof }],
        cellAssessment: {
          score: proof ? 100 : 0,
          corrected: false,
          criteria: { Nachweis: proof ? 100 : 0 },
          reason: proof ? 'Gelöst' : 'Begründung fehlt',
        },
      };
    }
    const r = await check(transfers);
    input.transfers = transfers;
    input.executed = r;
    const inconclusive = ['unresolved', 'noPathFound'].includes(r.status);
    const score = cellScore(task, r, probe);
    return {
      input,
      cellAssessment: {
        ...score,
        reason: cellReasons[r.status] ?? r.status,
        corrected: !!probe && probe.status !== 'clear',
        detail: [
          r.action,
          r.id && 'Teil ' + r.id,
          r.from && 'Platz ' + r.from,
          r.elapsed != null && r.elapsed.toFixed(2) + ' s statt höchstens ' + r.latest + ' s',
          r.pair?.join(' / '),
          r.step && 'Transport ' + r.step,
          r.seconds != null && r.seconds.toFixed(2) + ' s',
        ]
          .filter(Boolean)
          .join(' · '),
      },
      checks: [
        {
          label: cellReasons[r.status] ?? r.status,
          passed: r.status === 'clear',
          actual: inconclusive ? { kind: 'unevaluable', status: r.status } : r.status,
        },
        { label: 'Zellprüfung erhält den Ausgangszustand', passed: cad.serialize() === saved },
      ],
    };
  } finally {
    signal.removeEventListener('abort', cancel);
    cad.dispose();
  }
}

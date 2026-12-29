// Two shared machine stations per part. Windows are measured from release
// until the next pickup starts. A slot may also require a change of grasp.
const roll = { N: 0, U: 90, D: -90, R: 180 };
const pose = (a, k, lift = 0) => [a, 0, 0, 0, lift, roll[k]];
const slot = (a, allowed) => ({ poses: Object.fromEntries([...allowed].map((k) => [k, pose(a, k)])) });
const part = (from, to, work, grips, n) => ({
  from,
  to,
  size: [72, 124 + n * 12, 60 + n * 4],
  grips: [...grips],
  work: work.map(([station, min, max, turn = 0]) => ({ station, min, max, turn })),
});

export function expertCells(seed = 1) {
  const layouts = [
    {
      label: 'Härten und Prüfen',
      category: 'Zwei gemeinsame Stationen',
      angles: { A: -120, B: 20, C: 128, H: -50, M: 75 },
      allowed: { A: 'NUD', B: 'NUR', C: 'NDR', H: 'NUDR', M: 'NUDR' },
      parts: {
        X: part(
          'A',
          'B',
          [
            ['H', 9, 16, 90],
            ['M', 4, 12],
          ],
          'NUD',
          0,
        ),
        Y: part(
          'B',
          'C',
          [
            ['H', 6, 14],
            ['M', 8, 15, 90],
          ],
          'NUR',
          1,
        ),
        Z: part(
          'C',
          'A',
          [
            ['H', 10, 16],
            ['M', 5, 13, 90],
          ],
          'NDR',
          2,
        ),
      },
      maxSeconds: 76,
    },
    {
      label: 'Zwei gekoppelte Platzwechsel',
      category: 'Drei gemeinsame Stationen',
      angles: { A: -144, B: -45, C: 54, D: 146, H: 0, M: 100, K: -92 },
      allowed: { A: 'NDU', B: 'RNU', C: 'DRN', D: 'UDR', H: 'NUDR', M: 'NUDR', K: 'NUDR' },
      parts: {
        X: part(
          'A',
          'B',
          [
            ['H', 11, 20, 90],
            ['M', 7, 18, 90],
          ],
          'NUD',
          0,
        ),
        Y: part(
          'B',
          'A',
          [
            ['K', 8, 22, 90],
            ['H', 11, 21, 90],
          ],
          'NUR',
          1,
        ),
        Z: part(
          'C',
          'D',
          [
            ['M', 7, 18, 90],
            ['K', 10, 22, 90],
          ],
          'NDR',
          2,
        ),
        W: part(
          'D',
          'C',
          [
            ['H', 9, 21, 90],
            ['K', 8, 20, 90],
          ],
          'UDR',
          3,
        ),
      },
      maxSeconds: 106,
    },
  ];
  return layouts.map(({ label, category, angles, allowed, parts, maxSeconds }, i) => {
    const stations = {},
      grips = {},
      via = {};
    if (seed % 2 === 0) {
      // Reflect the gripper detents around 45°. Empty trips from home
      // change duration, so the first variant cannot simply be replayed.
      const flip = { N: 'U', U: 'N', D: 'R', R: 'D' };
      for (const key of Object.keys(allowed)) allowed[key] = [...allowed[key]].map((k) => flip[k]).join('');
      for (const p of Object.values(parts)) p.grips = p.grips.map((k) => flip[k]);
    }
    for (const [k, v] of Object.entries(roll)) grips[k] = { center: [920, 100, 1060], rotation: [-v, 0, 0] };
    for (const [key, a] of Object.entries(angles)) stations[key] = slot(a * (seed % 2 ? 1 : -1), allowed[key]);
    for (const [from, s] of Object.entries(stations))
      for (const [to, t] of Object.entries(stations)) {
        if (from === to) continue;
        const pass = (via[from + '>' + to] = {});
        for (const k of Object.keys(s.poses))
          if (t.poses[k]) pass[k] = [pose(s.poses[k][0], k, -36), pose(t.poses[k][0], k, -36)];
      }
    return {
      id: 'cell-shift-' + (9 + i),
      level: 9 + i,
      category,
      label,
      seed,
      check: 'cell',
      match: true,
      requests: 2,
      seconds: 240,
      prompt:
        'Arbeite für jedes Werkstück die Liste work in Reihenfolge ab, dann an sein Ziel. Keine anderen Ablagen. Jede Maschine fasst ein Teil. min/max sind Sekunden vom Ende der Ablage bis zum Beginn des nächsten Zugriffs. Bei früher Ankunft wartet der Arm automatisch, sonst keine Wartebefehle. turn=90 erfordert 90° Griffwechsel am Platz (modulo 360), 0 ist frei. Leerfahrten direkt. Mit Last vor und nach jedem Schwenk je 0,8 s Hub über A5. Rückkehr zählt mit.',
      maxMoves: Object.keys(parts).length * 3,
      idealSeconds: maxSeconds,
      spatial: {
        axes: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'],
        obstacles: [],
        selfPairs: [
          ['A1', 'A6'],
          ['A2', 'A6'],
          ['A1', 'A5'],
        ],
        clearance: 5,
        maxSeconds,
        zones: [{ center: [0, 0, 1650], size: [2250, 2250, 80] }],
        cell: { axis: 'A6', stations, parts, grips, via, exactRoute: true },
      },
    };
  });
}

// Independent search in joint travel time, with no CAD calls. The winning
// candidates must subsequently pass the continuous swept-envelope check.
export function searchShifts(task, signal) {
  const { stations, parts } = task.spatial.cell;
  const places = Object.keys(stations);
  const pos = (s) => Object.values(stations[s].poses)[0][0];
  const jobs = Object.entries(parts).map(([id, p]) => {
    const seq = [p.from, ...p.work.map((w) => w.station), p.to];
    return {
      index: 0,
      stamp: 0,
      wrist: 0,
      legs: seq.slice(1).map((to, i) => {
        const from = seq[i],
          work = p.work[i - 1];
        return {
          from,
          to,
          work,
          a: pos(from),
          b: pos(to),
          carry: 2.6 + Math.abs(pos(from) - pos(to)) / 45,
          options: p.grips
            .filter((k) => stations[from].poses[k] && stations[to].poses[k])
            .map((k) => ({ v: roll[k], cmd: id + '>' + to + '@' + k })),
        };
      }),
    };
  });
  const busy = Object.fromEntries(places.map((k) => [k, Object.values(parts).some((p) => p.from === k)]));
  const moves = [],
    stats = { nodes: 0, expired: 0, deadEnds: 0, complete: 0, within: 0, fastest: Infinity, finalists: [] };
  function visit(t, a, w) {
    if ((++stats.nodes & 4095) === 1) signal?.throwIfAborted();
    if (moves.length === task.maxMoves) {
      const seconds = t + Math.max(Math.abs(a), Math.abs(w)) / 45;
      stats.complete++;
      if (seconds <= task.spatial.maxSeconds + 1e-8) {
        stats.within++;
        stats.finalists.push({ seconds, moves: moves.slice() });
      }
      if (seconds < stats.fastest - 1e-8) {
        stats.fastest = seconds;
        stats.best = moves.slice();
      }

      return;
    }
    for (const j of jobs) {
      const l = j.legs[j.index];
      if (l?.work && t > j.stamp + l.work.max + 1e-8) {
        stats.expired++;
        return;
      }
    }
    let choices = 0;
    for (const j of jobs) {
      const l = j.legs[j.index];
      if (!l || busy[l.to]) continue;
      const prev = j.stamp,
        old = j.wrist;
      for (const { v, cmd } of l.options) {
        if (l.work?.turn && Math.abs(v - old) % 180 !== 90) continue;
        let arrival = t + Math.max(Math.abs(a - l.a), Math.abs(w - v)) / 45;
        if (l.work) {
          if (arrival > prev + l.work.max + 1e-8) {
            stats.expired++;
            continue;
          }
          arrival = Math.max(arrival, prev + l.work.min);
        }
        choices++;
        j.index++;
        busy[l.from] = false;
        busy[l.to] = true;
        j.stamp = arrival + l.carry;
        j.wrist = v;
        moves.push(cmd);
        visit(j.stamp, l.b, v);
        moves.pop();
        j.index--;
        busy[l.from] = true;
        busy[l.to] = false;
        j.stamp = prev;
        j.wrist = old;
      }
    }
    if (!choices) stats.deadEnds++;
  }
  visit(0, 0, 0);
  return stats;
}

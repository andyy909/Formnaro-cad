import { datumStep, measureDatum } from './datum-geometry.mjs';
import { identify } from './survey.mjs';
const types = {
  frame: 'Lokale Maße',
  datum: 'Bezugsfläche',
  tilt: 'Neigung zur Normalen',
  path: 'Axiale Länge',
  points: 'Eintritt und Austritt',
};
const names = { top: 'Oberseite', bottom: 'Unterseite', end: 'Stirnseite +X', side: 'Längsseite +Y' };
const vec = (v) => '(' + v.join(' · ') + ')';
function check(ok, msg = 'Die KI-Auswahl stimmt nicht mit den Messwerten überein.') {
  if (!ok) throw Error(msg);
}
export async function inspectDatum(oc, job, predict) {
  const trace = [];
  let part, selected, face;
  const finish = (kind, message, values = {}) => ({ kind, trace, part, selected, face, values, message });
  async function ask(prompt) {
    const raw = await predict(prompt);
    trace.push({ prompt, raw });
    let cmd;
    try {
      cmd = JSON.parse(raw);
    } catch {
      throw Error('Keine gültige Werkzeugauswahl.');
    }
    return cmd;
  }
  try {
    const cmd = await ask('Platte: ' + job.text);
    if (cmd === null) return finish('Ablehnung', 'Hier sind ausschließlich Messaufträge für Platten möglich.');
    check(
      Array.isArray(cmd) && typeof cmd[0] === 'string' && Object.hasOwn(types, cmd[0]),
      'Keine eindeutige Messung gewählt.',
    );
    const [op, which] = cmd;
    const hole = op !== 'frame' && op !== 'datum';
    check(
      cmd.length === (op === 'frame' ? 1 : 2) &&
        (op !== 'datum' || (typeof which === 'string' && Object.hasOwn(names, which))) &&
        (!hole || ['left', 'right', 'only'].includes(which)),
      'Messziel unklar.',
    );
    check(
      !/langloch|fräs|entfern|versetz|aufweiten|vertief|enlarge|deepen|\bslot\b|move the|widen|delete|rotate the|verschieb/i.test(
        job.text,
      ),
      'In diesem Modus wird die Geometrie nur vermessen.',
    );
    part = measureDatum(oc, job.bytes ?? datumStep(oc, job.demo));
    const aim = op === 'datum' ? which : 'top';
    const ref = await ask(
      'Bezug: ' + aim + '\nFlächenpaare nach Abstand in mm (+ / -):\n' + part.rows.map((r) => r.join(' ')).join('\n'),
    );
    if (part.ambiguous)
      return finish('Rückfrage', 'Gleiche Seitenmaße. Welche Flächen und welche Kante sollen den Bezug festlegen?');
    const row = part.rows[{ top: 0, bottom: 0, end: 2, side: 1 }[aim]],
      id = row[aim === 'bottom' ? 2 : 1];
    check(JSON.stringify(ref) === JSON.stringify(['face', id]));
    face = id;
    const plane = part.planes.find((v) => v.id === id);
    const summary =
      names[aim] +
      ' · Fläche ' +
      id +
      ' · Außennormale ' +
      vec(plane.normal) +
      ' · Abstand zur Gegenseite ' +
      row[0] +
      ' mm.';
    const frame =
      'L × B × D · ' +
      part.size.join(' × ') +
      ' mm.\nUrsprung im Raum ' +
      vec(part.origin) +
      ' mm. Lokale Achsen X ' +
      vec(part.axes[0]) +
      ' Y ' +
      vec(part.axes[1]) +
      ' Z ' +
      vec(part.axes[2]) +
      '.';
    if (!hole)
      return finish('Messung', summary + '\n' + frame, {
        size: part.size,
        origin: part.origin,
        normal: plane.normal,
        span: row[0],
      });
    const next = await ask(
      'Ziel: ' +
        which +
        ' / measure\nBohrungen nach X aufsteigend:\n' +
        (part.holes.map((h) => [h.id, h.x, h.diameter, h.type].join(' ')).join('\n') || 'leer'),
    );
    const target = identify(part, 'measure', which);
    check(JSON.stringify(next) === JSON.stringify(target));
    if (next[0] === 'none') return finish('Stopp', 'Keine Durchgangsbohrung gefunden.');
    if (next[0] === 'ask')
      return finish(
        'Rückfrage',
        'Mehrere passende Bohrungen. Bitte das Ziel präzisieren.\n' +
          part.holes.map((h) => h.id + ' bei X' + h.x + ' Y' + h.y).join(' · '),
      );
    selected = next[1];
    const h = part.holes.find((h) => h.id === selected);
    const lines = {
      tilt: 'Neigung zur Flächennormalen ' + h.angle + '°',
      path: 'Achsweg ' + h.length + ' mm bei ' + part.size[2] + ' mm Dicke',
      points: 'Lokal von ' + vec(h.entry) + ' nach ' + vec(h.exit) + ' mm',
    };
    return finish(
      'Messung',
      types[op] +
        ' · Bohrung ' +
        h.id +
        ' · Ø' +
        h.diameter +
        ' mm\n' +
        [op, ...Object.keys(lines).filter((k) => k !== op)].map((k) => lines[k]).join('\n') +
        '\n' +
        summary +
        '\nWeltkoordinaten von ' +
        vec(h.worldIn) +
        ' nach ' +
        vec(h.worldOut) +
        ' mm. Achsrichtung ' +
        vec(h.axis) +
        '.',
      { size: part.size, normal: plane.normal, hole: h },
    );
  } catch (e) {
    return finish('Abgelehnt', String(e.message || 'Keine sichere Messung möglich.').slice(0, 200));
  }
}
export function datumAnswer(result) {
  const lines = [];
  for (const [i, t] of result.trace.entries()) {
    if (i) lines.push('Messung · ' + t.prompt);
    lines.push('KI · ' + t.raw);
  }
  return lines.join('\n') + '\n' + result.kind + ' · ' + result.message;
}

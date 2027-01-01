import { exampleStep, readPart, web, preview, rounded } from './survey-geometry.mjs';

const tools = { measure: 'axis', web: 'spacing', widen: 'radius', deep: 'floor' };
const surfaces = { top: 'Sackloch von oben', bottom: 'Sackloch von unten', through: 'Durchgang' };
const names = {
  stock: 'Außenmaße',
  list: 'Bohrungen erfassen',
  wall: 'Wand messen',
  measure: 'Lage und Profil',
  web: 'Stege prüfen',
  widen: 'Aufweiten',
  deep: 'Vertiefen',
};
function valid(condition, message = 'Unvollständiger oder nicht eindeutiger Modellvorschlag.') {
  if (!condition) throw Error(message);
}
function decode(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
function checkRequest(text, cmd) {
  valid(Array.isArray(cmd));
  const [op, sel, n] = cmd;
  const edit = op === 'widen' || op === 'deep';
  valid(Object.hasOwn(names, op) && typeof op === 'string');
  valid(cmd.length === (edit ? 3 : Object.hasOwn(tools, op) ? 2 : 1));
  const t = text.normalize('NFC').toLowerCase();
  valid(
    !/(?:langloch|langlöch|schlitz|\bslots?\b|fräs|(?:^|\s)nuts?\b|countersink|counterbore|senkung|gewinde|thread)/u.test(
      t,
    ),
    'Dieses Profil unterstützt die Bauteilprüfung noch nicht. Keine Bearbeitung.',
  );
  if (Object.hasOwn(tools, op)) valid(['right', 'left', 'only', 'top', 'bottom', 'through'].includes(sel));
  if (!edit) {
    valid(
      !/aufweit|erweiter|widen|enlarge|deepen|vertief|vergrößer|nicht|do not|never|cancel/.test(t),
      'Auftrag und gewählte Messung passen nicht zusammen.',
    );
    return;
  }
  const nums = t.match(/\d+(?:[.,]\d+)?/g) || [];
  valid(
    Number.isFinite(n) && n >= 0.5 && n <= 250 && nums.length === 1 && Number(nums[0].replace(',', '.')) === n,
    'Bitte genau ein positives Zielmaß in mm nennen.',
  );
  valid(
    !/[-−]\s*\d|["″]|(?<![\p{L}\p{N}_])(?:not|no|never|don.t|avoid|nicht|kein\w*|ohne|keinesfalls|oder|or|um|by|plus|minus|alle|beide|all|both|jedes?|zusätzlich|zusatz|nur messen|instead|statt|radius|cm|inch\w*|zoll|feet|ft|m|und|and|auch|new|neu\w*)(?![\p{L}\p{N}_])/u.test(
      t,
    ),
    'Nur eine eindeutige Änderung auf ein absolutes Zielmaß in mm möglich.',
  );
  const suffix = t.slice(t.indexOf(nums[0]) + nums[0].length).trim();
  valid(
    !suffix ||
      /^(?:mm\b\s*)?(?:(?:auf|aufbohren|erweitern|vertiefen|aufweiten|vergrößern|tief(?:e)?(?: bringen| setzen)?|deep|bitte|please)\s*)?[.?!]?$/.test(
        suffix,
      ),
    'Einheit oder Zusatz nicht unterstützt.',
  );
  const depth = /tief|depth|deepen/.test(t) && /\b(?:auf|to)\b/.test(t);
  const wide =
    /erweiter|aufweit|weite |aufbohr|vergrößer|bohre |enlarge|widen|open up|bore out|increase the diameter/.test(t);
  valid(op === 'deep' ? depth && !wide : wide && !depth, 'Änderung von Durchmesser oder Tiefe unklar.');
  const signs = {
    left: /link|left/,
    right: /recht|right/,
    top: /oben|ober|above|top|upper/,
    bottom: /unten|unter|below|bottom|lower/,
    through: /durchgang|durchgehend|through/,
  };
  const found = Object.keys(signs).filter((k) => signs[k].test(t));
  valid(
    found.length === 0 ? sel === 'only' : found.length === 1 && sel === found[0],
    'Ziel im Vorschlag stimmt nicht mit dem Auftrag überein.',
  );
}
export function identify(part, op, sel) {
  const a = part.holes;
  const selected = a.filter(
    (h) =>
      sel === 'only' || sel === h.type || (sel === 'left' && h.x === a[0].x) || (sel === 'right' && h.x === a.at(-1).x),
  );
  return !selected.length ? ['none'] : selected.length > 1 ? ['ask'] : [tools[op], selected[0].id];
}
function describe(h) {
  const entry = h.type === 'bottom' ? h.bottom : h.top;
  const floor = h.type === 'top' ? h.bottom : h.top;
  return (
    h.id +
    ' · ' +
    surfaces[h.type] +
    ' · X' +
    h.x +
    ' Y' +
    h.y +
    ' Ø' +
    h.diameter +
    ' · ' +
    rounded(h.top - h.bottom) +
    ' mm' +
    (h.type === 'through' ? ' · Z ' + h.bottom + '…' + h.top : ' · Eintritt Z' + entry + ' · Boden Z' + floor)
  );
}
export function measurement(part, op, sel) {
  return (
    'Ziel: ' +
    sel +
    ' / ' +
    op +
    '\nBohrungen nach X aufsteigend:\n' +
    (part.holes.map((h) => [h.id, h.x, h.diameter, h.type].join(' ')).join('\n') || 'leer')
  );
}
export async function inspectPart(oc, job, predict) {
  const trace = [];
  let part, expected, selected;
  const finish = (kind, message, values = {}) => ({ kind, message, trace, part, selected, expected, values });
  async function run(prompt) {
    const raw = await predict(prompt);
    trace.push({ prompt, raw });
    return decode(raw);
  }
  try {
    const cmd = await run('Auftrag: ' + job.text);
    if (cmd === null)
      return finish(
        'Ablehnung',
        'Kein eindeutiger Mess- oder Änderungsauftrag. Bitte einzeln und mit Zielmaß in mm formulieren.',
      );
    checkRequest(job.text, cmd);
    const [op, sel, value] = cmd;
    const snapshot = readPart(oc, job.bytes ?? exampleStep(oc, job.demo), op === 'stock');
    part = snapshot.part;
    const { size, min, max, holes } = part;
    if (op === 'stock')
      return finish(
        'Messung',
        'Außenmaße X × Y × Z · ' + size.join(' × ') + ' mm · Z ' + min[2] + '…' + max[2] + ' mm.',
        { size },
      );
    if (op === 'list')
      return finish('Messung', holes.map(describe).join('\n') || 'Keine senkrechte Bohrung vorhanden.', {
        count: holes.length,
      });
    if (op === 'wall') {
      if (!part.ring) return finish('Stopp', 'Keine einfache Hülse mit mittigem Durchgang.');
      const wall = rounded((size[0] - holes[0].diameter) / 2);
      return finish(
        'Messung',
        'Ø' + size[0] + ' außen · Ø' + holes[0].diameter + ' innen · radiale Wand ' + wall + ' mm.',
        { wall },
      );
    }
    const next = await run(measurement(part, op, sel));
    expected = identify(part, op, sel);
    valid(
      JSON.stringify(next) === JSON.stringify(expected),
      'Die Auswahl der KI passt nicht zum Messbefund. Keine Bearbeitung.',
    );
    if (next[0] === 'ask')
      return finish('Rückfrage', 'Mehrere passende Bohrungen. Welche ist gemeint?\n' + holes.map(describe).join('\n'));
    if (next[0] === 'none') return finish('Stopp', 'Keine passende Bohrung am Teil gefunden.');
    const target = holes.find((v) => v.id === next[1]);
    selected = target.id;
    const result = describe(target);
    if (op === 'measure') return finish('Messung', result, { target });
    const { gap, limit } = web(part, target, op === 'widen' ? value : target.diameter);
    const spacing = 'Kleinster Steg in XY ' + gap + ' mm bis ' + limit + '.';
    if (op === 'web') return finish('Messung', result + '\n' + spacing, { gap, limit });
    // Numeric feedback for the third inference, without a suggested action.
    const delta = rounded(value - (op === 'widen' ? target.diameter : target.top - target.bottom));
    const reserve = op === 'deep' && target.type !== 'through' ? rounded(size[2] - value - 1) : '-';
    const verdict = await run(
      'Prüfung: ' +
        next[0] +
        ' ' +
        target.id +
        ' ' +
        target.type +
        '\nGesperrt ' +
        (job.locked ? 'ja' : 'nein') +
        '\nZuwachs ' +
        delta +
        '\nStegreserve ' +
        rounded(gap - 1) +
        '\nBodenreserve ' +
        reserve,
    );
    if (job.locked) return finish('Stopp', result + '\nTeil gesperrt. Keine Vorschau.');
    if (op === 'widen' && value <= target.diameter)
      return finish('Stopp', result + '\nZieldurchmesser ist nicht größer.');
    if (op === 'deep') {
      if (target.type === 'through') return finish('Stopp', result + '\nDurchgang ohne vertiefbaren Boden.');
      if (value <= rounded(target.top - target.bottom))
        return finish('Stopp', result + '\nZieltiefe ist nicht größer.');
      if (rounded(size[2] - value) < 1)
        return finish('Stopp', result + '\nWeniger als 1 mm Restboden. Keine Vorschau.');
    }
    if (gap < 1) return finish('Stopp', result + '\n' + spacing + ' Laborgrenze 1 mm unterschritten.', { gap, limit });
    valid(
      Array.isArray(verdict) && verdict.length === 2 && verdict[0] === 'preview' && verdict[1] === target.id,
      'Die KI hat die Vorschau für das gemessene Ziel nicht bestätigt.',
    );
    const { changed, removed } = preview(oc, snapshot, target, op, value);
    return finish(
      'Vorschau',
      result +
        '\nNeu · ' +
        describe(changed) +
        '\n' +
        spacing +
        ' Abtrag ' +
        removed +
        ' mm³. Außenmaße und übrige Bohrungen geprüft.',
      { changed, removed, gap, limit },
    );
  } catch (e) {
    return finish('Abgelehnt', String(e.message || 'Ungültige Eingabe').slice(0, 200));
  }
}
export function answerText(r) {
  const cmd = decode(r.trace[0].raw);
  const lines = ['KI · ' + r.trace[0].raw];
  if (r.trace.length >= 2) {
    lines.push(
      'Messung · ' +
        r.part.holes.map((h) => h.id + ' X' + h.x + ' Ø' + h.diameter + ' ' + surfaces[h.type]).join(' | '),
    );
    lines.push('KI · ' + r.trace[1].raw);
  }
  if (r.trace.length === 3) {
    lines.push('Messung · ' + r.trace[2].prompt.split('\n').slice(1).join(' · '));
    lines.push('KI · ' + r.trace[2].raw);
  }
  lines.push(
    r.kind + (Array.isArray(cmd) && Object.hasOwn(names, cmd[0]) ? ' · ' + names[cmd[0]] : '') + '\n' + r.message,
  );
  return lines.join('\n');
}

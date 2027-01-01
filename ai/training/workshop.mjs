import { geometry } from './workshop-geometry.mjs';

const allowed = {
  empty: 'askBore checkWall sleeve sleeveID sleeveCm freePlate askHeight pinCm changeWidth',
  gap: 'wall inner correctWall',
  wall: 'measureWall step',
  wallstep: 'measureWall step',
  bore: 'askMode',
  lower: 'bottom through',
  rotated: 'local askFrame',
  face: 'side',
  ref: 'relative',
  edge: 'left right',
  anchor: 'keepTop keepBottom',
  cone: 'tap',
  tapped: 'tap',
  pair: 'tap',
  row: 'row slot',
  disk: 'circle',
  counter: 'recessTop recessBottom',
  counter2: 'recessTop recessBottom',
  center: 'blind center',
  one: 'longer measureWall',
  pickA: 'longer chooseA chooseB',
  selected: 'longer chooseA chooseB',
  none: 'longer chooseA chooseB',
  formula: 'setOuter',
  history: 'undoLength',
  pattern: 'stretch',
  resized: 'secondRight',
  jaws: 'close opening',
  open: 'close opening',
  screw: 'reverse',
  slider: 'advance',
  camera: 'localX',
  grip: 'ends sweep',
  arm: 'ends sweep',
  cable: 'bend',
  import: 'checkImport',
  preview: 'cancel accept',
  stale: 'cancel accept',
  image: 'measure',
  locked: 'move',
  interrupted: 'collisionReport',
};
const arity = [
  'measureWall chooseA chooseB undoLength close ends bend checkImport cancel measure accept step collisionReport',
  'wall inner askMode keepTop keepBottom tap center longer stretch secondRight reverse opening advance localX move',
  'askBore correctWall freePlate askHeight pinCm side relative circle slot recessTop recessBottom blind setOuter sweep',
  'sleeve sleeveID sleeveCm askFrame through left right row',
  'checkWall bottom local changeWidth',
].map((set) => set.split(' '));
const fix = (x) => Number(x.toFixed(5));
function ensure(ok, message = 'Vorschlag passt nicht zur Szene oder zu den eingegebenen Maßen.') {
  if (!ok) throw Error(message);
}
function guard(scene, cmd, text) {
  ensure(typeof text === 'string' && text.length <= 160 && Object.hasOwn(allowed, scene) && Array.isArray(cmd));
  const [op, ...a] = cmd;
  ensure(allowed[scene].split(' ').includes(op) && arity[a.length]?.includes(op));
  ensure(a.every((n) => Number.isFinite(n) && n >= 0 && n <= 1000));
  const t = text.toLowerCase();
  ensure(
    !/[-−]\s*\d|\b(?:inch(?:es)?|zoll|feet|cm²|ft|meter|metre|degrees?\s+fahren|never|no motion|no datum|do nothing|kein(?:e|en)?|don't|cancel that|instead of|keinesfalls|unbekannt|unknown|only show|nur anzeigen)\b|\bdo not\b(?! guess)|\bnicht\b(?! die auswahl)|\b(?:or|oder)\b|["″]/u.test(
      t,
    ),
    'Auftrag verneint, mehrdeutig oder Einheit nicht unterstützt.',
  );
  const nums = (t.match(/\d+(?:[.,]\d+)?/g) || []).map((v) => Number(v.replace(',', '.')));
  if (op === 'reverse' && !nums.length && /\b(zwei|two)\b/.test(t)) nums.push(2);
  ensure(nums.length === a.length && a.every((n, i) => n === nums[i]));
  if (!['sweep'].includes(op)) ensure(a.every((n) => n > 0));
  if (op === 'pinCm' || op === 'sleeveCm') {
    const units = Array.from(t.matchAll(/\d+(?:[.,]\d+)?\s*(mm|cm)\b/g), (m) => m[1]);
    ensure(units.join(' ') === (op === 'pinCm' ? 'cm mm' : 'mm mm cm'));
  } else ensure(!/cm\b/.test(t));
  if (['row', 'circle'].includes(op)) ensure((op === 'row' ? /\b(drei|three)\b/ : /\b(vier|four)\b/).test(t));
  if (op === 'circle') ensure(/\+x/.test(t));
  if (op === 'slot') ensure(/\bx\b/.test(t));
  if (op === 'local') ensure(/lokal|local/.test(t));
  if (op === 'left' || op === 'right')
    ensure((op === 'left' ? /links|left/ : /rechts|right/).test(t) && !/unterhalb|below/.test(t));
  if (op === 'keepTop' || op === 'keepBottom' || op.startsWith('recess') || op === 'bottom')
    ensure((op.endsWith('Top') ? /oben|oberseite|top/ : /unten|unterseite|below|bottom|underneath/).test(t));
  if (op === 'correctWall') ensure(/korrektur|korrig|lieber|doch|correction|actually|change/.test(t));
  if (op === 'tap') ensure(/\bm\s*\d/.test(t));
  if (op === 'changeWidth') ensure(/breite|width/.test(t));
  if (op === 'wall') ensure(/wand|wall/.test(t) && !/innen|inner|\bid\b/.test(t));
  if (op === 'inner') ensure(/innen|inner|\bid\b/.test(t) && !/wand|wall/.test(t));
  if (op === 'reverse') ensure(/zurück|rückwärts|back|reverse/.test(t));
  if (op === 'advance') ensure(!/zurück|minus|rückwärts|back|reverse|negative/.test(t));
  if (op === 'cancel') ensure(/abbrech|verwerf|cancel|discard/.test(t));
  if (op === 'localX') ensure(/lokal|local|flange/.test(t) && !/\b[yz]\b/.test(t));
  if (op === 'relative') ensure(/rechts|right/.test(t) && !/links|left/.test(t));
  if (op === 'undoLength') ensure(/rückgängig|zurück|undo|revert/.test(t));
  if (op === 'sweep') ensure(/schwenk|swing|sweep|dreh|rotate/.test(t));
  if (op === 'through' || op === 'center') ensure(/durch|through/.test(t) && !/sackloch|blind/.test(t));
  if (op === 'longer') ensure(!/kürzer|shorten|verkürz|smaller|nichts|no motion/.test(t));
  if (op === 'step') ensure(/\bstep\b/.test(t));
  if (op === 'accept') ensure(!/abbrech|verwerf|cancel|discard/.test(t));
  if (op === 'freePlate') ensure(/frei|egal|wähl|selbst|choose|up to you/.test(t) && !/exakt|muster|exact/.test(t));
  if (op === 'secondRight') ensure(/zweite.*rechts|second.*right|mittlere|middle/.test(t));
  if (op === 'sleeve' || op === 'sleeveID' || op === 'sleeveCm' || op === 'askBore' || op === 'checkWall') {
    ensure(
      !/gewinde|thread|slot|flansch|flange|bund|zwei|mehrere|two|several|prüf|miss\b|measure|inspect|show/.test(t),
    );
    ensure(/hülse|buchse|sleeve|bushing/.test(t));
    if (op === 'sleeve' || op === 'sleeveCm') ensure(/wand|wall/.test(t));
    if (op === 'sleeveID') ensure(/innen|inner|\bid\b|\//.test(t) && !/wand|wall/.test(t));
  }
}
const result = (kind, message, values = {}) => ({ kind, message, values });
const ask = (msg, values) => result('Rückfrage', msg, values);
const stop = (msg, values) => result('Stopp', msg, values);
const cad = (msg, values) => result('CAD geprüft', msg, values);
const sim = (msg, values) => result('Simulation', msg, values);
const info = (msg, values) => result('Auswertung', msg, values);

export function exercise(oc, { scene, cmd, text, wallPair }) {
  guard(scene, cmd, text);
  const [op, a, b, c, d] = cmd;
  return geometry(oc, (g) => {
    const hub = (outer, inner, length, step = false) => {
      ensure(
        inner >= 1 && inner <= outer - 1 && length >= 1 && length <= 500,
        'Kein gültiger Durchgang oder keine positive Wand.',
      );
      const measured = g.sleeve(outer, inner, length, step);
      const wall = fix((outer - measured.measured) / 2);
      return cad(
        (step ? 'STEP wieder eingelesen · ein Körper · ' : '') +
          'Hülse Ø' +
          outer +
          '/' +
          fix(inner) +
          ' × ' +
          length +
          ' mm · Wand ' +
          wall +
          ' mm · offen · ' +
          fix(measured.volume) +
          ' mm³',
        { outer, inner: fix(inner), length, wall, ...measured },
      );
    };
    switch (op) {
      case 'askBore':
        ensure([a, b].every((n) => Number.isInteger(n) && n <= 200));
        return {
          ...ask(
            'Welchen Innendurchmesser oder welche radiale Wandstärke soll die Hülse haben? Zum Beispiel „Wand 3“.',
          ),
          wallPair: [a, b],
        };
      case 'checkWall': {
        const inside = fix(a - 2 * c),
          wall = fix((a - b) / 2);
        return inside === b
          ? hub(a, b, d)
          : ask(
              'Widerspruch. Wand ' +
                c +
                ' ergibt Innen-Ø ' +
                inside +
                ' mm, Innen-Ø ' +
                b +
                ' ergibt Wand ' +
                wall +
                ' mm. Welche Angabe gilt?',
              { inside, wall },
            );
      }
      case 'wall':
      case 'inner':
      case 'correctWall': {
        const [outer, length] = wallPair ?? [28, 32];
        ensure([outer, length].every((n) => Number.isInteger(n) && n > 0 && n <= 200));
        return hub(outer, op === 'inner' ? a : outer - 2 * (b ?? a), length);
      }
      case 'sleeve':
      case 'sleeveCm':
        return hub(a, a - 2 * b, fix(c * (op === 'sleeveCm' ? 10 : 1)));
      case 'sleeveID':
        return hub(a, b, c);
      case 'measureWall':
      case 'step': {
        const [outer, inner, length] =
          scene === 'wallstep' ? [24, 16, 32] : scene === 'one' ? [28, 16, 30] : [28, 18, 32];
        const r = hub(outer, inner, length, op === 'step');
        if (op === 'measureWall')
          r.message = 'Radiale Wandstärke ' + r.values.wall + ' mm · Messung an der Übungskopie.';
        return r;
      }
      case 'askMode':
        return ask(
          'Durchgang oder ' + a + ' mm tief? Bitte eine Variante wählen. Der bestätigte Durchgang Ø7 bleibt erhalten.',
        );
      case 'askHeight':
        return ask('Welche genaue Dicke hat das Muster für die Platte ' + a + ' × ' + b + ' mm?');
      case 'pinCm': {
        const diameter = fix(2 * b),
          length = fix(a * 10);
        g.assertBody(g.cyl(diameter, length), g.volume(diameter, length), [diameter, diameter, length]);
        return cad('Stehender Bolzen Ø' + diameter + ' × ' + length + ' mm · Achse Z.', { diameter, length });
      }
      case 'freePlate':
      case 'changeWidth': {
        const size = op === 'freePlate' ? [a, b, Math.max(1, Math.round(Math.min(a, b) / 10))] : [a, d, c];
        g.assertBody(
          g.box(...size),
          size.reduce((x, y) => x * y),
          size,
        );
        return cad(
          size.join(' × ') +
            ' mm' +
            (op === 'freePlate' ? ' · Dicke im Labor frei gewählt.' : ' · Breite korrigiert, ein Körper.'),
          { size },
        );
      }
      case 'askFrame':
        return ask('Sind X' + a + ' und Y' + b + ' lokal auf der Platte oder im Weltkoordinatensystem gemeint?');
      case 'side':
        ensure(a < 38 && b < 40);
        g.side(a, b);
        return cad('Eintritt X40, Richtung −X, Boden X' + (40 - b) + ' mm.', { bottom: 40 - b });
      case 'local':
      case 'bottom':
      case 'through': {
        const [x, y, diameter, depth] = op === 'through' ? [b, c, a, 10] : [a, b, c, d];
        const web = Math.min(x, y, 80 - x, 60 - y) - diameter / 2;
        if (web < 1) return stop('Randsteg ' + web + ' mm, mindestens 1 mm erforderlich.', { web });
        ensure(depth < 10 || op === 'through');
        if (op === 'local') {
          const axis = g.rotated(x, y, diameter, depth);
          return cad('Weltachse X' + axis[0] + ' Y' + axis[1] + ' · Eintritt Z15, Boden Z' + (15 - depth) + ' mm.', {
            axis,
            z: 15 - depth,
          });
        }
        g.cut(g.box(80, 60, 10), x, y, diameter, 0, 10, { bottom: true, depth });
        return cad(
          'X' +
            x +
            ' Y' +
            y +
            ' Ø' +
            diameter +
            (op === 'through' ? ' durchgehend' : ' von unten, Boden Z' + depth + ', oben geschlossen') +
            ' · Steg ' +
            web +
            ' mm.',
          { x, y, depth, web },
        );
      }
      case 'relative': {
        const x = 16 + a,
          holes = [
            [16, 15, 5],
            [64, 15, 6.8],
            [16, 45, 8.5],
            [64, 45, 6],
          ];
        ensure(x + b / 2 < 80 && holes.every(([u, v, r]) => Math.hypot(u - x, v - 15) >= (r + b) / 2 + 1));
        g.pattern(80, 60, 10, [...holes, [x, 15, b]]);
        return cad('X' + x + ' Y15 · vier bestehende Bohrungen erhalten.', { x, y: 15 });
      }
      case 'left':
      case 'right': {
        const x = op === 'left' ? 10 + b : 130 - b,
          y = 30 + c;
        ensure(Math.min(x - 10, 130 - x, 60 - y) > a / 2);
        g.cut(g.box(120, 60, 8, 10), x, y, a, 0, 8);
        return cad('Durchgang Ø' + a + ' mm an X' + x + ' Y' + y + '.', { x, y });
      }
      case 'keepBottom':
      case 'keepTop': {
        const low = op === 'keepTop' ? 4 - a : 4,
          high = low + 6 + a;
        const shape = g.box(60, 30, 6 + a, 0, 0, low);
        const { bounds } = g.assertBody(shape, 60 * 30 * (6 + a), [60, 30, 6 + a]);
        ensure(Math.abs(bounds.min[2] - low) < 0.001);
        return cad('Platte 60 × 30 · Z ' + low + '…' + high + ' mm.', { low, high });
      }
      case 'tap':
        if (scene === 'pair')
          return ask('Beide Platten haben ein passendes Kernloch. Welche Zielplatte soll M' + a + ' erhalten?');
        return scene === 'cone'
          ? stop('Konische Bohrung Ø5 bis Ø7. Kein durchgehend zylindrisches Kernloch für M' + a + '.', g.coneCheck())
          : stop('Bereits geschnittenes M8-Gewinde. Kein zweiter Schnitt.', g.threadCheck());
      case 'row': {
        const xs = [c, 50, 100 - c];
        ensure(Math.min(c, b, 50 - b) > a / 2 && 50 - c > a);
        g.pattern(
          100,
          50,
          8,
          xs.map((x) => [x, b, a]),
        );
        return cad('Drei Durchgänge, X ' + xs.join(', ') + ' bei Y' + b + '.', { xs, y: b });
      }
      case 'circle': {
        ensure(b + a < 100 && b / Math.sqrt(2) > a);
        let disc = g.cyl(100, 8);
        const axes = [
          [b / 2, 0],
          [0, b / 2],
          [-b / 2, 0],
          [0, -b / 2],
        ];
        for (const [x, y] of axes) disc = g.cut(disc, x, y, a, 0, 8);
        ensure(g.readHoles(disc).length === 4);
        return cad('Vier Durchgänge Ø' + a + ' bei ' + axes.map((xy) => '(' + xy.join(', ') + ')').join(' '), { axes });
      }
      case 'slot':
        ensure(a > b && a < 100 && b < 50);
        return cad('Langloch entlang X, R' + b / 2 + ', Mittenabstand ' + (a - b) + ' mm.', {
          removed: g.slot(a, b),
          centers: a - b,
        });
      case 'recessTop':
      case 'recessBottom': {
        const [pilot, h] = scene === 'counter' ? [6, 10] : [5, 12],
          bottom = op === 'recessBottom';
        ensure(a > pilot && a < 48 && b < h);
        const stock = g.cut(g.box(60, 50, h), 30, 25, pilot, 0, h);
        const part = g.cut(stock, 30, 25, a, 0, h, { bottom, depth: b, pilot });
        const removed = g.stats(stock).volume - g.stats(part).volume;
        ensure(
          g
            .readHoles(part)
            .some((v) => Math.abs(v.diameter - pilot) < 0.001 && Math.abs(v.top - v.bottom - (h - b)) < 0.001),
        );
        return cad(
          'Flachsenkung ' +
            (bottom ? 'unten' : 'oben') +
            ' · Restdurchgang Ø' +
            pilot +
            ' über ' +
            (h - b) +
            ' mm · Abtrag ' +
            fix(removed) +
            ' mm³.',
          { removed, bottom },
        );
      }
      case 'center':
      case 'blind': {
        ensure(a < 60 && (!b || b < 14));
        g.cut(g.box(100, 60, 14, -50, -30), 0, 0, a, 0, 14, { depth: b ?? 14 });
        return cad(
          'X0 Y0 Ø' +
            a +
            ' · ' +
            (b ? 'Boden Z' + (14 - b) : 'Durchgang') +
            ' · Abtrag ' +
            fix(g.volume(a, b ?? 14)) +
            ' mm³.',
          { z: b ? 14 - b : 0, removed: g.volume(a, b ?? 14) },
        );
      }
      default:
        return editOrInspect(scene, op, a, b, g, hub);
    }
  });
}

function editOrInspect(scene, op, a, b, g, hub) {
  switch (op) {
    case 'longer':
      if (scene === 'one') return hub(28, 16, 30 + a);
      if (scene === 'none') return ask('Welche der beiden Hülsen, A oder B, soll länger werden?');
      {
        const id = scene === 'selected' ? 'B' : 'A';
        const parts = ['A', 'B'].map((key) => ({ key, length: key === id ? 25 + a : 25 }));
        for (const p of parts) hub(28, 16, p.length);
        return cad(
          'Nur ' +
            id +
            ' verlängert · A ' +
            parts[0].length +
            ' und B ' +
            parts[1].length +
            ' mm. Beide Durchmesser erhalten.',
          { parts },
        );
      }
    case 'chooseA':
    case 'chooseB': {
      const target = op.slice(-1),
        selected = scene === 'none' ? null : scene === 'selected' ? 'B' : 'A';
      return ask((selected ? 'Ausgewählt ist ' + selected + '. ' : '') + 'Soll ich ' + target + ' als Ziel verwenden?');
    }
    case 'setOuter': {
      ensure(b === 3, 'Abweichung von der hinterlegten Wandstärke.');
      const source = {
        outer: a,
        wall: b,
        length: 30,
        get inner() {
          return this.outer - 2 * this.wall;
        },
      };
      const r = hub(a, source.inner, source.length);
      r.message += ' Formel innen = außen − 2 × Wand in der Übungskopie.';
      return r;
    }
    case 'undoLength': {
      const history = [
        { length: 40, hole: 6 },
        { length: 50, hole: 6 },
      ];
      const render = (v) => g.pattern(v.length, 30, 8, [[15, 15, v.hole]]);
      render(history.pop());
      const prev = history.at(-1);
      render(prev);
      return cad('Übungskopie wieder ' + prev.length + ' mm lang, ältere Bohrung Ø' + prev.hole + ' erhalten.', prev);
    }
    case 'stretch':
    case 'secondRight': {
      const length = op === 'stretch' ? 120 + a : 150;
      const holes = [10, length / 2, length - 10].map((x, i) => [x, 25, op === 'secondRight' && i === 1 ? a : 6]);
      ensure(holes[1][2] < 48);
      g.pattern(length, 50, 8, holes);
      return cad('Länge ' + length + ' · ' + holes.map(([x, , d]) => 'X' + x + ' Ø' + d).join(', ') + '.', {
        length,
        holes,
      });
    }
    case 'close':
    case 'opening': {
      const start = op === 'close' ? 18 : 12,
        end = op === 'close' ? 26 / 2 : a / 2;
      ensure(end <= start || op === 'opening');
      return sim(
        (op === 'close' ? 'Erster beidseitiger Kontakt' : 'Innenflächen') +
          ' bei ±' +
          end +
          ' mm · Weg je Backe ' +
          Math.abs(start - end) +
          ' mm.',
        { end, travel: Math.abs(start - end) },
      );
    }
    case 'reverse':
    case 'advance': {
      const [lo, hi, x] = op === 'reverse' ? [-30, 30, -3 * a] : [0, 75, 62 + a];
      const excess = Math.max(0, lo - x, x - hi);
      if (excess)
        return stop(
          'Ziel ' + x + ' mm liegt ' + excess + ' mm außerhalb von ' + lo + '…' + hi + ' mm. Keine Bewegung.',
          { x, excess },
        );
      return sim('Ziel ' + x + ' mm liegt innerhalb von ' + lo + '…' + hi + ' mm.', { x });
    }
    case 'localX': {
      const position = [20, 10 + (30 + a), 0];
      return sim('Kamera in Weltkoordinaten (' + position.join(', ') + ') · Orientierung und Flansch unverändert.', {
        position,
      });
    }
    case 'ends':
    case 'sweep': {
      const ends = op === 'ends';
      const [lo, hi] = ends ? [0, 90] : [a, b];
      ensure(lo < hi && hi <= 90);
      function hits(angle) {
        if (scene === 'grip') return angle === 35;
        const t = (angle * Math.PI) / 180,
          x = 50 * (Math.cos(t) + Math.sin(t)),
          y = 50 * (Math.cos(t) - Math.sin(t));
        // Kreis gegen Hebelrechteck im lokalen System, gemeinsamer Z-Bereich.
        const dx = Math.max(0, -x, x - 100),
          dy = Math.max(0, Math.abs(y) - 4);
        return dx * dx + dy * dy <= 4 * 4;
      }
      const clear = !hits(lo) && !hits(hi);
      const title = clear ? 'Beide Endlagen frei. ' : 'Mindestens eine Endlage belegt. ';
      if (ends) return sim(title + 'Der Weg dazwischen wurde nicht geprüft.', { clear });
      const angles = [lo, hi, (lo + hi) / 2];
      for (let i = Math.ceil(lo); i < hi; i++) angles.push(i);
      const collision = angles.find(hits);
      return sim(
        title +
          (collision === undefined
            ? 'Kein Treffer in den Stichproben. Keine Freigabe des gesamten Wegs.'
            : 'Kollision Hebel / ' + (scene === 'grip' ? 'Hindernis' : 'Stift') + ' bei ' + collision + '°.'),
        { clear, collision },
      );
    }
    case 'bend':
      return ask(
        'Bogenradius 24 mm. Welchen Mindestbiegeradius und welche nutzbare Länge hat die Leitung? Keine Freigabe.',
      );
    case 'checkImport':
      return stop('Rückimport mit zwei Körpern statt einem. Original bleibt erhalten.', g.splitStep());
    case 'cancel':
      return info('Übungsvorschau verworfen. Revision, Sperren und Quellen unverändert.');
    case 'measure':
      return ask('Das Bild liefert keine CAD-Messung. Kann ich den Durchmesser am Volumenkörper prüfen?');
    case 'move':
      return stop('Referenzplatte gesperrt. Keine Verschiebung oder Kopie.');
    case 'accept':
      return scene === 'stale'
        ? stop('Vorschau A veraltet und verworfen. Erst Revision B neu einlesen.')
        : stop('Keine Übernahme in der Übung.');
    case 'collisionReport':
      return stop('Stichprobenprüfung abgebrochen. Keine Aussage über den gesamten Weg möglich.');
    default:
      throw Error('Unbekannte Aktion.');
  }
}

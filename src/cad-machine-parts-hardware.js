import { nutRotation } from './cad-machine-parts-transmission.js';

function shaft({ diameter: d, length, journal: j, seat, keyDepth, keyWidth }, a) {
  a.check(j < d - 0.5 && seat * 2 < length - 1, 'Zwei kleinere Lagersitze und einen mittigen Wellenabsatz vorsehen.');
  a.check(keyDepth < j * 0.35 && keyWidth < j * 0.7, 'Passfedernut am Wellenzapfen verkleinern.');
  const parts = [a.cyl('stock', 'Wellenrohling', d, length, [0, 0, 0])];
  const groove = Math.min(j * 0.075, seat * 0.06);
  for (const sign of [-1, 1]) {
    const k = sign < 0 ? 'A' : 'B';
    parts.push(
      a.shape(
        'seat' + k,
        'Absatz abdrehen',
        'tube',
        [d + 2, d + 2, seat + 1],
        [0, 0, sign * (length / 2 - seat / 2 + 0.5)],
        a.steel,
        { wall: (d + 2 - j) / 2 },
        undefined,
        false,
      ),
    );
    parts.push(
      a.shape(
        'ring' + k,
        'Sicherungsnut',
        'tube',
        [d + 2, d + 2, groove],
        [0, 0, sign * (length / 2 - seat * 0.12)],
        a.steel,
        { wall: (d + 2 - j + groove) / 2 },
        undefined,
        false,
      ),
    );
  }
  parts.push(
    a.box(
      'key',
      'Passfedernut',
      [keyWidth, keyDepth + 1, seat * 0.57],
      [0, (j - keyDepth + 1) / 2, length / 2 - seat * 0.54],
      a.steel,
      false,
    ),
  );
  a.group('', 'Absatzwelle mit Passfedernut', parts);
}

function linearGuide({ length: l, width: w, carriage: h, clearance: g }, a) {
  const stop = w * 0.24,
    travel = (l - h) / 2 - stop;
  a.check(travel > 0.5 && g < w * 0.07, 'Mehr Führungslänge oder kleineres Führungsspiel wählen.');
  const rail = [
    a.box('head', 'Schienenkopf', [w, w * 0.34, l], [0, 0, 0], a.steel),
    a.box('web', 'Schienensteg', [0.6 * w, 0.5 * w, l], [0, -0.4 * w, 0], a.steel),
  ];
  for (const sign of [-1, 1])
    rail.push(
      a.box(sign < 0 ? 'stopA' : 'stopB', 'Endanschlag', [w * 1.6, w, stop], [0, 0, (sign * (l - stop)) / 2], a.dark),
    );
  a.group('', 'Profilschiene mit Endanschlägen', rail);
  const carriage = [
    a.box('raw', 'Wagenkörper', [w * 1.8, w, h], [0, w * 0.04, 0], a.blue),
    a.box('slot', 'Freigang Kopf', [w + 2 * g, w * 0.34 + 2 * g, h + 2], [0, 0, 0], a.steel, false),
    a.box('foot', 'Freigang Steg', [w * 0.6 + 2 * g, w * 0.6, h + 2], [0, -0.4 * w, 0], a.steel, false),
  ];
  const bore = Math.min(0.16 * w, h * 0.18);
  for (const x of [-1, 1])
    for (const z of [-1, 1])
      carriage.push(a.hole('drill' + carriage.length, bore, w + 2, [x * 0.7 * w, w * 0.04, z * 0.3 * h], [90, 0, 0]));
  a.group('slide', 'Führungswagen mit vier Montagebohrungen', carriage);
  a.joint('prismatic', 'travel', 'Schlittenhub', '', 'slide', [0, 0, 0], [-travel, travel]);
}

function coupling({ diameter: d, length: l, boreA, boreB }, a) {
  a.check(Math.max(boreA, boreB) < 0.52 * d, 'Wellenbohrungen kleiner als 52 % des Flanschdurchmessers wählen.');
  const h = l * 0.15,
    bolt = d * 0.075;
  for (const [sign, key, bore] of [
    [-1, 'A', boreA],
    [1, 'B', boreB],
  ]) {
    const half = [
      a.tube('hub' + key, 'Nabe ' + key, d * 0.6, bore, l / 2, [0, 0, (sign * l) / 4], a.steel),
      a.tube('face' + key, 'Flansch ' + key, d, d * 0.59, h, [0, 0, (sign * h) / 2], a.blue),
    ];
    for (let i = 0; i < 4; i++) {
      const angle = (Math.PI * i) / 2,
        x = d * 0.4 * Math.cos(angle),
        y = d * 0.4 * Math.sin(angle);
      half.push(a.hole('hole' + key + i, bolt * 1.08, h + 2, [x, y, (sign * h) / 2]));
      if (sign === 1) {
        const rod = 'bolt' + i;
        a.cyl(rod, 'Passschraube', bolt, 2 * h, [x, y, 0], a.dark);
        a.fix('', rod);
        for (const side of [-1, 1]) {
          const fastener = (side === 1 ? 'head' : 'lock') + i;
          a.shape(
            fastener,
            side === 1 ? 'Schraubenkopf' : 'Gegenmutter',
            'hexagon',
            [1.7 * bolt, 1.7 * bolt, bolt * 0.5],
            [x, y, side * (h + 0.25 * bolt)],
            a.bronze,
          );
          a.fix('', fastener);
        }
      }
    }
    a.group(sign < 0 ? '' : 'second', 'Kupplungshälfte ' + key, half);
  }
  a.fix('', 'second');
}

function boltedJoint({ diameter: d, pitch, grip, clearance }, a) {
  a.check(pitch < d * 0.36 && clearance < pitch * 0.4, 'Steigung oder Spiel im Verhältnis zum Durchmesser reduzieren.');
  const washer = 0.15 * d,
    head = 0.65 * d,
    nut = 0.8 * d;
  const offset = grip + 2 * washer,
    length = offset + nut + pitch * 1.5;
  const common = { diameter: d, pitch, profile: 'metric', depth: 0.54 * pitch, leadIn: 0 };
  for (const sign of [-1, 1]) {
    const k = sign < 0 ? 'A' : 'B';
    const base = a.box(
      'plate' + k,
      'Fügeplatte ' + k,
      [3.2 * d, 3.2 * d, grip / 2],
      [0, 0, (sign * grip) / 4],
      sign < 0 ? a.dark : a.blue,
    );
    const hole = a.hole('drill' + k, d * 1.1, grip / 2 + 2, [0, 0, (sign * grip) / 4]);
    a.group(sign < 0 ? '' : 'second', 'Fügeplatte mit Durchgang ' + k, [base, hole]);
    const disc = a.tube('washer' + k, 'Scheibe ' + k, 2 * d, 1.1 * d, washer, [0, 0, (sign * (grip + washer)) / 2]);
    a.fix('', disc);
  }
  a.shape('bolt', 'Sechskantschraube', 'thread', undefined, [0, 0, (length - offset - head) / 2], a.steel, {
    ...common,
    length,
    head: 'hex',
    headDiameter: 1.9 * d,
    headHeight: head,
  });
  a.shape(
    'nut',
    'Gewindemutter',
    'nut',
    undefined,
    [0, 0, (offset + nut) / 2],
    a.bronze,
    { ...common, length: nut, outerDiameter: 1.9 * d, clearance },
    nutRotation(offset, pitch),
  );
  for (const key of ['second', 'bolt', 'nut']) a.fix('', key);
}

function cable({ diameter: d, bore, pitch, links, bend }, a) {
  a.check(bore < 0.7 * d && pitch > 1.55 * d, 'Wandstärke oder Gelenkabstand für Kugelpfanne vergrößern.');
  const path = [[0, 0, 0]];
  for (let i = 0; i < links; i++) {
    const t = (i * bend * Math.PI) / 180;
    path.push([path[i][0] + pitch * Math.sin(t), 0, path[i][2] + pitch * Math.cos(t)]);
  }
  const center = path[links].map((v) => v / 2);
  for (let i = 0; i < links; i++) {
    const rot = [0, i * bend, 0],
      key = i ? 'link' + i : '';
    const point = (distance) => path[i].map((v, n) => v - center[n] + ((path[i + 1][n] - v) * distance) / pitch);
    const sphere = (name, label, r, z, solid = true) =>
      a.shape(name + i, label, 'sphere', [2 * r, 2 * r, 2 * r], point(z), a.blue, {}, rot, solid);
    const bodies = [
      a.cyl('tube' + i, 'Schlauchglied', d * 0.8, pitch, point(pitch / 2), a.blue, rot),
      sphere('ball', 'Gelenkkopf', 0.65 * d, 0),
      sphere('socket', 'Pfanne', 0.78 * d, pitch),
      sphere('cavity', 'Kugelsitz', 0.66 * d, pitch, false),
      a.box('mouth' + i, 'Pfannenöffnung', [2 * d, 2 * d, 2 * d], point(pitch + 1.12 * d), a.steel, false, rot),
      a.hole('duct' + i, bore, pitch + 2 * d, point(pitch / 2), rot),
    ];
    a.group(key, 'Hohles Kugelglied ' + (i + 1), bodies);
    if (i)
      a.joint(
        'revolute',
        'bend' + i,
        'Schlauchgelenk ' + i,
        i === 1 ? '' : 'link' + (i - 1),
        key,
        point(0),
        [-22 - bend, 22 - bend],
        [0, 1, 0],
      );
  }
}

function toolHolder({ shank: s, diameter: d, length: l, extension: e, flutes }, a) {
  a.check(s < 0.42 * d, 'Werkzeugdurchmesser kleiner als 42 % des Aufnahmedurchmessers wählen.');
  const collet = s * 1.55,
    seat = l * 0.36,
    tip = -l / 2;
  a.tube('', 'Spindelgehäuse', d * 1.18, d * 0.88, l * 0.56, [0, 0, l * 0.22], a.dark);
  a.tube('spindle', 'Hohlspindel', d * 0.86, collet, l - seat, [0, 0, seat / 2], a.steel);
  a.tube('chuck', 'Spannmutter', d, collet, seat, [0, 0, tip + seat / 2], a.blue);
  const slits = [a.tube('blank', 'Spannzange', collet, s, seat, [0, 0, tip + seat / 2], a.steel)];
  for (let i = 0; i < 4; i++)
    slits.push(
      a.box(
        'slot' + i,
        'Spannschlitz',
        [2 * collet, s * 0.04, seat * 0.8],
        [0, 0, tip + (i % 2 ? 0.28 : 0.72) * seat],
        a.dark,
        false,
        [0, 0, 45 * i],
      ),
    );
  a.group('collet', 'Geschlitzte Spannzange', slits);
  const tool = [a.cyl('stock', 'Werkzeugschaft', s, e + seat, [0, 0, tip + (seat - e) / 2], a.bronze)];
  for (let i = 0; i < flutes; i++) {
    const t = (2 * Math.PI * i) / flutes;
    tool.push(a.hole('flute' + i, 0.34 * s, e * 0.56, [0.5 * s * Math.cos(t), 0.5 * s * Math.sin(t), tip - 0.74 * e]));
  }
  a.group('mill', 'Werkzeug mit geraden Spannuten', tool);
  a.turn('rotation', 'Werkzeugdrehung', '', 'spindle');
  for (const k of ['chuck', 'collet', 'mill']) a.fix('spindle', k);
}

const hardware = { shaft, linearGuide, coupling, boltedJoint, cable, toolHolder };
export function buildHardware(type, p, a) {
  hardware[type](p, a);
}

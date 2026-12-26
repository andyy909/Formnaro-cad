import { gearContour } from './cad-recipes.js';

// Native phase is measured from the negative end and accepts integer degrees.
// Rotate the complete nut to retain sub-degree alignment for fractional grips.
export function nutRotation(distance, pitch, starts = 1, hand = 'right') {
  const turns = distance / pitch;
  return [0, 0, (((turns - Math.round(turns)) * 360) / starts) * (hand === 'right' ? 1 : -1)];
}

function screwDrive({ diameter: d, pitch, starts, length, nutLength, clearance, hand }, a) {
  const wall = Math.max(2, d * 0.25),
    end = Math.min(d * 0.45, length * 0.13),
    travel = (length - nutLength) / 2 - 0.2;
  a.check(pitch < d * 0.65 && clearance < pitch * 0.25, 'Gewindesteigung oder Spiel ist für den Durchmesser zu groß.');
  a.check(
    travel > 0 && nutLength >= pitch && length >= 2 * pitch * starts,
    'Spindel verlängern oder Mutter und Steigung verkleinern.',
  );
  a.check(
    (travel * 360) / (pitch * starts) <= 36000,
    'Hub überschreitet den Drehbereich. Steigung oder Gangzahl erhöhen.',
  );
  const pair = { diameter: d, profile: 'trapezoid', pitch, starts, hand, leadIn: 0 };
  a.shape('screw', 'Spindel', 'thread', undefined, [0, 0, 0], a.steel, { ...pair, length });
  a.shape(
    'nut',
    'Gewindemutter',
    'nut',
    undefined,
    [0, 0, 0],
    a.bronze,
    {
      ...pair,
      length: nutLength,
      clearance,
      outerShape: 'round',
      outerDiameter: d + 2 * wall,
    },
    nutRotation((length - nutLength) / 2, pitch, starts, hand),
  );
  const journal = 0.8 * (d - pitch),
    collar = 0.12 * d,
    bearingStart = length / 2 + collar + 0.1;
  for (const sign of [-1, 1]) {
    const side = sign < 0 ? 'A' : 'B',
      extension = end + 2 * collar + 0.1;
    a.cyl(
      'journal' + side,
      'Wellenzapfen ' + side,
      journal,
      extension,
      [0, 0, (sign * (length + extension)) / 2],
      a.steel,
    );
    a.tube('collar' + side, 'Anlaufring ' + side, d, journal, collar, [0, 0, (sign * (length + collar)) / 2], a.dark);
    a.fix('screw', 'journal' + side);
    a.fix('screw', 'collar' + side);
    a.tube(
      sign === -1 ? '' : 'support',
      'Führungsbuchse',
      d + 2 * wall,
      journal + 0.1,
      end,
      [0, 0, sign * (bearingStart + end / 2)],
      a.blue,
    );
  }
  const inner = d + 2 * wall,
    flangeLength = Math.min(wall, nutLength / 2);
  const mount = [a.tube('rim', 'Mitnehmerflansch', inner + 2 * wall, inner, flangeLength, [0, 0, 0], a.bronze)];
  for (let i = 0; i < 4; i++) {
    const t = (i * Math.PI) / 2,
      r = (inner + wall) / 2;
    mount.push(a.hole('mountHole' + i, 0.52 * wall, flangeLength + 1, [r * Math.cos(t), r * Math.sin(t), 0]));
  }
  a.group('flange', 'Mitnehmer mit vier Montagebohrungen', mount);
  a.fix('nut', 'flange');
  a.fix('', 'support');
  const rotary = a.turn('rotation', 'Spindeldrehung', '', 'screw', [0, 0, 0], (travel * 360) / (pitch * starts));
  const linear = a.joint('prismatic', 'travel', 'Vorschub', '', 'nut', [0, 0, 0], [-travel, travel]);
  a.joints.push({
    op: 'joint',
    action: 'drive-create',
    drive: {
      id: a.id('lead'),
      name: a.name('Gewindetrieb'),
      kind: 'screw',
      rotary,
      linear,
      pitch,
      starts,
      direction: hand === 'right' ? -1 : 1,
    },
  });
}

function bearing({ bore, diameter: d, width, rollers }, a) {
  const gap = (d - bore) / 2,
    outer = d - 0.5 * gap,
    inner = bore + 0.5 * gap;
  const pitch = (outer + inner) / 2,
    size = (outer - inner) / 2 - 0.06;
  a.check(
    gap >= 2 && size + 0.2 < pitch * Math.sin(Math.PI / rollers),
    'Kein Platz für diese Rollenzahl zwischen den Laufbahnen.',
  );
  a.tube('', 'Außenring', d, outer, width, [0, 0, 0], a.dark);
  a.tube('race', 'Innenring', inner, bore, width, [0, 0, 0], a.steel);
  const length = width * 0.74;
  const bodies = [];
  for (let i = 0; i < rollers; i++) {
    const phi = (i * 2 * Math.PI) / rollers;
    bodies.push(
      a.cyl(
        'roll' + i,
        'Zylinderrolle ' + (i + 1),
        size,
        length,
        [(pitch / 2) * Math.cos(phi), (pitch / 2) * Math.sin(phi), 0],
        a.steel,
      ),
    );
  }
  // Combine disconnected repeated elements only. The components stay editable
  // as individual native sources, using one joint for the set.
  a.group('rollers', 'Rollensatz', bodies);
  for (const sign of [-1, 1]) {
    const key = sign < 0 ? 'cageA' : 'cageB';
    a.tube(key, 'Käfigring', outer - 0.16, inner + 0.16, width * 0.1, [0, 0, sign * width * 0.43], a.bronze);
    a.fix('rollers', key);
  }
  const shaft = a.turn('rotation', 'Innenringdrehung', '', 'race');
  const cage = a.turn('orbit', 'Umlauf des Käfigs', '', 'rollers');
  // Pure rolling with stationary outer race, nominal rolling diameters.
  const numerator = Math.round((inner * 5000) / pitch);
  a.gear(shaft, cage, numerator, 10000, 'internal');
}

function gearPair({ module: m, teethA, teethB, boreA, boreB, width, backlash }, a) {
  const distance = (m * (teethA + teethB)) / 2,
    plate = Math.max(m * 2, 3);
  const ends = [
    [-distance / 2, teethA, boreA, 'A'],
    [distance / 2, teethB, boreB, 'B'],
  ];
  const thick = Math.max(boreA, boreB) + 4 * m;
  const carrier = [
    a.box('bridge', 'Lagerplatte', [distance + thick, thick, plate], [0, 0, -width / 2 - plate / 2 - 0.5], a.blue),
  ];
  for (const [x, teeth, bore, key] of ends) {
    a.check(bore < m * (teeth - 2.5) - 0.2, 'Nabenbohrung liegt außerhalb des Fußkreises.');
    const p = { module: m, teeth, bore, thickness: width, backlash };
    const angle = key === 'B' && teeth % 2 === 0 ? 180 / teeth : 0;
    // create.pos specifies the local box centre, not the shaft centre. The
    // negative X extreme for an odd wheel is on the nearest tooth-tip arc.
    const contour = gearContour(p);
    const xMin = Math.min(
      ...contour.segments.flatMap((s) => (s.kind === 'arc' ? [s.start[0], s.end[0], s.through[0]] : [])),
    );
    const offset = teeth % 2 ? (contour.dimensions.outer / 2 + xMin) / 2 : 0;
    a.shape(
      'gear' + key,
      'Stirnrad ' + teeth + ' Zähne',
      'gear',
      undefined,
      [x + offset, 0, 0],
      key === 'A' ? a.bronze : a.steel,
      p,
      [0, 0, angle],
    );
    a.cyl('axle' + key, 'Achse ' + key, bore - 0.1, width + plate + 1, [x, 0, -plate / 2], a.dark);
    carrier.push(a.hole('seat' + key, bore, plate + 2, [x, 0, -width / 2 - plate / 2 - 0.5]));
  }
  a.group('', 'Lagerplatte mit Achsbohrungen', carrier);
  const rotations = ends.map(([x, , , key]) => {
    a.fix('', 'axle' + key, [x, 0, 0]);
    return a.turn(
      'rotation' + key,
      'Stirnrad ' + key,
      '',
      'gear' + key,
      [x, 0, 0],
      (36000 * Math.min(teethA, teethB)) / (key === 'A' ? teethA : teethB),
    );
  });
  a.gear(...rotations, teethA, teethB);
}

function driveUnit({ diameter: d, length, shaft, extension }, a) {
  a.check(
    shaft < d * 0.4 && extension >= shaft * 0.2,
    'Welle benötigt Platz für Rotor und Stator sowie einen Überstand am Lager.',
  );
  const end = length / 2,
    cover = length * 0.1,
    hub = shaft * 1.6;
  a.tube('', 'Motorgehäuse', d, d * 0.8, length, [0, 0, 0], a.blue);
  a.tube('stator', 'Statorpaket', d * 0.8, d * 0.64, length - 2 * cover, [0, 0, 0], a.bronze);
  a.cyl('rotor', 'Läufer', d * 0.62, length - 2 * cover - 0.5, [0, 0, 0], a.dark);
  a.turn('rotation', 'Motorwelle', '', 'rotor');
  a.fix('', 'stator');
  for (const sign of [-1, 1]) {
    const k = sign > 0 ? 'lid' : 'back';
    a.tube(k, 'Lagerschild', d * 0.8, shaft + 0.2, cover, [0, 0, (sign * (length - cover)) / 2], a.steel);
    a.fix('', k);
  }
  const start = end - cover - 0.25,
    mid = end + hub,
    tail = mid + hub;
  a.cyl('motor', 'Motorwelle', shaft, mid - 0.1 - start, [0, 0, (start + mid - 0.1) / 2]);
  a.cyl('output', 'Abtriebswelle', shaft, tail + extension - mid - 0.1, [0, 0, (mid + 0.1 + tail + extension) / 2]);
  for (const sign of [-1, 1]) {
    const k = sign < 0 ? 'clampA' : 'clampB';
    a.tube(k, 'Kupplungsnabe', 2 * shaft, shaft, hub * 0.7, [0, 0, mid + sign * hub * 0.45], a.steel);
    a.fix('rotor', k);
  }
  a.tube('insert', 'Elastomerring', 2 * shaft, shaft + 0.2, 0.2 * hub, [0, 0, mid], a.bronze);
  a.tube(
    'bearing',
    'Abtriebsbuchse',
    2.2 * shaft,
    shaft + 0.15,
    0.5 * shaft,
    [0, 0, mid + hub * 0.8 + 0.25 * shaft],
    a.blue,
  );
  a.fix('', 'bearing');
  for (const k of ['motor', 'output', 'insert']) a.fix('rotor', k);
}

const transmission = { screwDrive, bearing, gearPair, driveUnit };
export function buildTransmission(type, p, a) {
  if (!Object.hasOwn(transmission, type)) return false;
  transmission[type](p, a);
  return true;
}

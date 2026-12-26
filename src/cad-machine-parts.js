// Compiles assemblies into regular Formnaro commands. No new document node type,
// model mutation, worker side channel or application-specific geometry cache.
import { Euler, Matrix4, Vector3 } from 'three';
import { buildTransmission } from './cad-machine-parts-transmission.js';
import { buildHardware } from './cad-machine-parts-hardware.js';

const mm = (value, minimum = 0.1, maximum = 500) => ({ type: 'number', default: value, minimum, maximum });
const count = (value, minimum, maximum) => ({ ...mm(value, minimum, maximum), type: 'integer' });
const define = (name, description, fields) => ({ name, description, fields });

const families = {
  screwDrive: define(
    'Gewindetrieb',
    'Trapezspindel mit gelagerten Wellenzapfen und Flanschmutter. Hub und Drehung sind gekoppelt.',
    {
      diameter: mm(16, 6, 120),
      pitch: mm(4, 0.5, 20),
      starts: count(1, 1, 4),
      length: mm(60, 12, 1000),
      nutLength: mm(16, 3, 200),
      clearance: mm(0.15, 0.02, 1),
      hand: { type: 'string', enum: ['right', 'left'], default: 'right' },
    },
  ),
  bearing: define(
    'Rollenlager',
    'Zylindrische Laufbahnen, Rollen und zwei Käfigringe. Der Käfig umläuft mit der theoretischen Abrollübersetzung.',
    {
      bore: mm(20, 3, 300),
      diameter: mm(44, 8),
      width: mm(14, 4, 150),
      rollers: count(10, 4, 36),
    },
  ),
  shaft: define('Absatzwelle', 'Zwei Lagersitze, Freistiche für Sicherungsringe und Passfedernut am Abtrieb.', {
    diameter: mm(30, 8, 300),
    length: mm(120, 12, 2000),
    journal: mm(20, 4, 280),
    seat: mm(30, 6),
    keyWidth: mm(6, 1, 50),
    keyDepth: mm(2, 0.2, 25),
  }),
  linearGuide: define('Linearführung', 'T-Schiene mit durchbohrtem Führungswagen, Endanschlägen und Hubbegrenzung.', {
    length: mm(180, 30, 3000),
    width: mm(20, 6, 120),
    carriage: mm(44, 12, 350),
    clearance: mm(0.15, 0.02, 1),
  }),
  coupling: define('Flanschkupplung', 'Zwei Naben mit getrennten Wellenbohrungen und vier durchgehenden Schrauben.', {
    boreA: mm(12, 2, 100),
    boreB: mm(16, 2, 100),
    diameter: mm(46, 12, 240),
    length: mm(40, 8, 250),
  }),
  boltedJoint: define(
    'Schraubverbindung',
    'Zwei durchbohrte Platten, zwei Scheiben, Sechskantschraube und Mutter mit passendem Innengewinde.',
    {
      diameter: mm(8, 3, 48),
      pitch: mm(1.25, 0.4, 6),
      grip: mm(12, 2, 200),
      clearance: mm(0.15, 0.02, 0.8),
    },
  ),
  gearPair: define('Stirnradpaar', 'Zwei Evolventenräder auf gemeinsamer Lagerplatte mit außenverzahnter Kopplung.', {
    module: mm(2, 0.5, 10),
    teethA: count(20, 18, 120),
    teethB: count(36, 18, 120),
    boreA: mm(10, 1, 200),
    boreB: mm(12, 1, 200),
    width: mm(12, 1, 130),
    backlash: mm(0.1, 0, 2),
  }),
  driveUnit: define(
    'Motor und Abtrieb',
    'Motorgehäuse, Rotor, Wellen, Kupplung und Abtriebslager mit gemeinsamem Drehantrieb.',
    {
      diameter: mm(60, 20, 300),
      length: mm(75, 12, 400),
      shaft: mm(12, 3, 80),
      extension: mm(28, 4, 200),
    },
  ),
  cable: define(
    'Gelenkschlauch',
    'Bewegliche Hohlglieder mit gebohrten Kugelgelenken. Der erste Anschluss bleibt fest. Biegung in der lokalen XZ-Ebene.',
    {
      diameter: mm(10, 4, 60),
      bore: mm(5, 1, 35),
      pitch: mm(16, 6, 160),
      links: count(5, 2, 12),
      bend: mm(12, -22, 22),
    },
  ),
  toolHolder: define(
    'Werkzeugaufnahme',
    'Drehbare Spindel mit geschlitzter Spannzange, Mutter, Schaft und genutetem Werkzeug.',
    {
      shank: mm(12, 2, 40),
      diameter: mm(48, 12, 160),
      length: mm(70, 18, 300),
      extension: mm(42, 8, 200),
      flutes: count(3, 2, 6),
    },
  ),
};
const axisMap = { Z: [0, 0, 0], X: [0, 90, 0], Y: [-90, 0, 0] };
const fields = {
  op: { const: 'machine' },
  as: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,39}$' },
  parentId: {
    type: 'string',
    minLength: 1,
    maxLength: 200,
    description:
      'Optionaler Träger als Wurzel-ID oder $Alias. Die Basis wird in Weltkoordinaten starr daran angebunden.',
  },
  axis: { enum: Object.keys(axisMap), default: 'Z' },
  pos: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'number', minimum: -100000, maximum: 100000 } },
};
export const machinePartsCatalog = Object.fromEntries(
  Object.entries(families).map(([type, { name, description, fields: limits }]) => {
    const params = Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, v.default]));
    return [
      type,
      {
        name,
        description,
        params,
        limits: structuredClone(limits),
        example: { op: 'machine', type, as: type + '1', pos: [0, 0, 0], params: { ...params } },
      },
    ];
  }),
);
export const machinePartsSchema = {
  type: 'object',
  required: ['op', 'type', 'as'],
  properties: { ...fields, type: { enum: Object.keys(families) }, params: { type: 'object' } },
  additionalProperties: false,
  oneOf: Object.entries(families).map(([type, { fields: properties }]) => ({
    properties: {
      type: { const: type },
      params: { type: 'object', properties: structuredClone(properties), additionalProperties: false },
    },
  })),
};
function check(ok, message) {
  if (!ok) throw Object.assign(Error('Maschinenbau: ' + message), { code: 'MACHINE_PART_INVALID' });
}
function plain(x) {
  return x && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype;
}
function parameters(command) {
  check(
    plain(command) &&
      command.op === 'machine' &&
      Object.hasOwn(families, command.type) &&
      typeof command.type === 'string',
    'Unbekannter Baugruppentyp.',
  );
  check(
    Object.keys(command).every((k) => Object.hasOwn(machinePartsSchema.properties, k)),
    'Unbekanntes Befehlsfeld.',
  );
  const { type, as, params = {}, pos = [0, 0, 0], axis = 'Z' } = command;
  check(
    typeof as === 'string' && new RegExp(fields.as.pattern).test(as),
    'Eindeutiger Alias mit maximal 40 Zeichen erforderlich.',
  );
  check(typeof axis === 'string' && Object.hasOwn(axisMap, axis), 'Achse X, Y oder Z wählen.');
  check(
    Array.isArray(pos) && pos.length === 3 && Array.from(pos).every((v) => Number.isFinite(v) && Math.abs(v) <= 100000),
    'Drei endliche Positionswerte in mm angeben.',
  );
  const schema = families[type].fields;
  if (command.parentId !== undefined)
    check(
      typeof command.parentId === 'string' && command.parentId.trim() && command.parentId.length <= 200,
      'Gültige Träger-ID angeben.',
    );
  check(
    plain(params) && Object.keys(params).every((k) => Object.hasOwn(schema, k)),
    'Unbekannte Parameter für ' + type + '.',
  );
  return Object.fromEntries(
    Object.entries(schema).map(([k, f]) => {
      const v = Object.hasOwn(params, k) ? params[k] : f.default;
      check(
        f.enum
          ? f.enum.includes(v)
          : Number.isFinite(v) && v >= f.minimum && v <= f.maximum && (f.type !== 'integer' || Number.isInteger(v)),
        k + ' für ' + type + ' außerhalb des Wertebereichs.',
      );
      return [k, v];
    }),
  );
}

const rad = Math.PI / 180;
const rotation = ([x, y, z]) => new Matrix4().makeRotationFromEuler(new Euler(x * rad, y * rad, z * rad, 'ZYX'));
function assembly({ as, axis = 'Z', pos = [0, 0, 0] }) {
  const commands = [],
    joints = [],
    frame = rotation(axisMap[axis]);
  const world = (v) =>
    new Vector3(...v)
      .applyMatrix4(frame)
      .add(new Vector3(...pos))
      .toArray();
  const dir = (v) => new Vector3(...v).transformDirection(frame).toArray();
  const orientation = (r) =>
    new Euler()
      .setFromRotationMatrix(frame.clone().multiply(rotation(r)), 'ZYX')
      .toArray()
      .slice(0, 3)
      .map((v) => v / rad);
  const id = (key) => (key ? as + '_' + key : as);
  const name = (text) => as + ' · ' + text;
  const steel = '#9caebd',
    dark = '#344f64',
    blue = '#36688a',
    bronze = '#c78a42';
  function shape(key, text, type, size, center, color = steel, params = {}, rot = [0, 0, 0], solid = true) {
    commands.push({
      op: 'create',
      as: id(key),
      name: name(text),
      type,
      ...(size ? { size } : {}),
      pos: world(center),
      color,
      params,
      rot: orientation(rot),
      solid,
    });
    return key;
  }
  const cyl = (key, text, d, h, c, color, rot, solid = true) =>
    shape(key, text, 'cylinder', [d, d, h], c, color, {}, rot, solid);
  const hole = (key, d, h, c, rot) => cyl(key, 'Bohrung', d, h, c, steel, rot, false);
  const tube = (key, text, d, bore, h, c, color, rot) =>
    shape(key, text, 'tube', [d, d, h], c, color, { wall: (d - bore) / 2 }, rot);
  const box = (key, text, size, c, color, solid = true, rot) => shape(key, text, 'box', size, c, color, {}, rot, solid);
  function group(key, text, parts) {
    commands.push({ op: 'group', as: id(key), name: name(text), targets: parts.map((k) => '$' + id(k)) });
    return key;
  }
  function joint(kind, key, text, parent, child, origin = [0, 0, 0], range, axis = [0, 0, 1]) {
    const ref = id(key);
    joints.push({
      op: 'joint',
      action: 'create',
      joint: {
        id: ref,
        name: name(text),
        kind,
        parentId: '$' + id(parent),
        childId: '$' + id(child),
        origin: world(origin),
        axis: dir(axis),
        ...(range ? { limits: { min: range[0], max: range[1] } } : {}),
      },
    });
    return ref;
  }
  function fix(parent, child, c) {
    joint('fixed', 'fix_' + child, 'Mitnahme ' + child, parent, child, c);
  }
  function turn(key, text, parent, child, c, limit = 36000) {
    return joint('revolute', key, text, parent, child, c, [-limit, limit]);
  }
  function gear(a, b, teethA, teethB, kind = 'external') {
    joints.push({
      op: 'joint',
      action: 'gear-create',
      gear: { id: id('ratio'), name: name('Übersetzung'), jointA: a, jointB: b, teethA, teethB, kind },
    });
  }
  return {
    commands,
    joints,
    check,
    id,
    name,
    steel,
    dark,
    blue,
    bronze,
    shape,
    cyl,
    hole,
    tube,
    box,
    group,
    joint,
    fix,
    turn,
    gear,
  };
}

export function expandMachineParts(command) {
  const p = parameters(command),
    a = assembly(command);
  if (!buildTransmission(command.type, p, a)) buildHardware(command.type, p, a);
  if (command.parentId !== undefined) {
    a.joints.push({
      op: 'joint',
      action: 'create',
      joint: {
        id: a.id('mount'),
        name: a.name('Montage am Träger'),
        kind: 'fixed',
        parentId: command.parentId,
        childId: '$' + command.as,
        origin: [...(command.pos ?? [0, 0, 0])],
      },
    });
  }
  return [...a.commands, ...a.joints];
}

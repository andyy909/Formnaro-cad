import CAPACITY from '../backend/cad-capacity.json' with { type: 'json' };
import { CAD_JOINT_LIMITS } from './cad-joint-limits.js';

const FORMAT = 'formnaro-cad-exchange',
  VERSION = 1,
  MOTION_VERSION = 2,
  UNITS = Object.freeze({ length: 'mm', angle: 'rad' }),
  COORDINATES = Object.freeze({ handedness: 'right', up: '+Z' }),
  MAX_RECORDS = CAPACITY.roots,
  MAX_JOINTS = CAD_JOINT_LIMITS.moving,
  // The stored motion ranges of the native joint data: 36000° (100 turns) in
  // rad and 100000 mm. A package outside them could not be reconstructed.
  MAX_ANGLE = 200 * Math.PI,
  MAX_TRAVEL = 100000,
  JOINT_KINDS = Object.freeze(['fixed', 'revolute', 'prismatic']),
  AXIS_TOLERANCE = 1e-9,
  MATRIX_TOLERANCE = 1e-6,
  ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/,
  SHA256 = /^[0-9a-f]{64}$/;

function readId(value, message) {
  if (typeof value !== 'string' || !ID.test(value)) throw Error(message);
  return value;
}

function readName(value, message) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 200 ||
    !value.isWellFormed() ||
    /[\u0000-\u001f\u007f]/.test(value)
  )
    throw Error(message);
  return value;
}

function fields(value, keys, label, optionalKeys = []) {
  if (
    !value ||
    typeof value !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    !keys.every((key) => Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !keys.includes(key) && !optionalKeys.includes(key))
  )
    throw Error('Ungültige Felder im CAD-Austauschmanifest (' + label + ').');
  return value;
}

function readParts(source, keys, label) {
  if (!Array.isArray(source) || !source.length || source.length > MAX_RECORDS)
    throw Error(label + ' im CAD-Austauschmanifest erfordern 1 bis ' + MAX_RECORDS + ' Einträge.');

  return Array.from(source, (entry) => {
    const value = fields(entry, keys, label);
    readId(value.id, 'Ungültige CAD-Austausch-ID (' + label + ').');
    readName(value.name, 'Ungültiger CAD-Austauschname (' + label + ').');
    return { ...value };
  });
}

function readCoordinates(source, size, label) {
  const kind = size === 3 ? '3D-Vektor' : '2D-Punkt',
    message = 'Ungültiger ' + kind + ' im CAD-Austauschmanifest (' + label + ').';
  if (!Array.isArray(source) || source.length !== size) throw Error(message);
  return Array.from(source, (value) => {
    if (!Number.isFinite(value)) throw Error(message);
    return value;
  });
}

// Sketches and joints share one frame convention: an origin and two unit axes
// at a right angle. The third axis is their cross product, so it is neither
// stored nor accepted as a field, and a frame can never be sheared or scaled.
function requireRigidAxes(xAxis, yAxis, subject, detail) {
  if (Math.abs(Math.hypot(...xAxis) - 1) > AXIS_TOLERANCE || Math.abs(Math.hypot(...yAxis) - 1) > AXIS_TOLERANCE)
    throw Error(subject + ' benötigt Einheitsachsen' + detail + '.');
  if (Math.abs(xAxis[0] * yAxis[0] + xAxis[1] * yAxis[1] + xAxis[2] * yAxis[2]) > AXIS_TOLERANCE)
    throw Error(subject + ' benötigt senkrechte Achsen' + detail + '.');
}

function readSketchPlane(source, sketchId) {
  const label = 'Bezugsebene der CAD-Austauschskizze ' + sketchId,
    value = fields(source, ['origin', 'xAxis', 'yAxis'], label),
    origin = readCoordinates(value.origin, 3, 'Ursprung der CAD-Austauschskizze ' + sketchId),
    xAxis = readCoordinates(value.xAxis, 3, 'X-Achse der CAD-Austauschskizze ' + sketchId),
    yAxis = readCoordinates(value.yAxis, 3, 'Y-Achse der CAD-Austauschskizze ' + sketchId);
  requireRigidAxes(xAxis, yAxis, 'CAD-Austauschbezugsebene', ' (' + sketchId + ')');
  // The normal is xAxis × yAxis. Unit, perpendicular axes make it unit length,
  // so consumers derive it without normalising or storing another field.
  return { origin, xAxis, yAxis };
}

/** A joint endpoint frame lives in the local body frame of its occurrence.
 * The joint axis is the frame's +Z axis, derived as xAxis × yAxis. */
function readJointFrame(source, jointId, endpoint) {
  const suffix = ' des ' + endpoint + 'rahmens des CAD-Austauschgelenks ' + jointId,
    value = fields(source, ['origin', 'xAxis', 'yAxis'], endpoint + 'rahmen des CAD-Austauschgelenks ' + jointId),
    origin = readCoordinates(value.origin, 3, 'Ursprung' + suffix),
    xAxis = readCoordinates(value.xAxis, 3, 'X-Achse' + suffix),
    yAxis = readCoordinates(value.yAxis, 3, 'Y-Achse' + suffix);
  requireRigidAxes(xAxis, yAxis, 'CAD-Austauschgelenk', ' (' + jointId + ')');
  return { origin, xAxis, yAxis };
}

function readSketchCurves(source, sketchId) {
  const label = 'Kurven der CAD-Austauschskizze ' + sketchId;
  if (!Array.isArray(source) || !source.length) throw Error(label + ' erfordern mindestens einen Eintrag.');
  const ids = new Set();
  return Array.from(source, (entry) => {
    if (!entry || typeof entry !== 'object' || !['line', 'circle'].includes(entry.type))
      throw Error('Nicht unterstützter Kurventyp im CAD-Austauschmanifest (' + sketchId + ').');
    const value = fields(
      entry,
      entry.type === 'line' ? ['id', 'type', 'start', 'end'] : ['id', 'type', 'center', 'diameter'],
      label,
    );
    readId(value.id, 'Ungültige Kurvenkennung im CAD-Austauschmanifest (' + sketchId + ').');
    if (ids.has(value.id)) throw Error('Doppelte Kurvenkennung in CAD-Austauschskizze (' + sketchId + ').');
    ids.add(value.id);
    if (value.type === 'line') {
      const start = readCoordinates(value.start, 2, 'Startpunkt der CAD-Austauschkurve ' + value.id),
        end = readCoordinates(value.end, 2, 'Endpunkt der CAD-Austauschkurve ' + value.id);
      if (start[0] === end[0] && start[1] === end[1])
        throw Error('CAD-Austauschlinie benötigt verschiedene Start- und Endpunkte (' + value.id + ').');
      return { id: value.id, type: 'line', start, end };
    }
    const center = readCoordinates(value.center, 2, 'Mittelpunkt der CAD-Austauschkurve ' + value.id);
    if (typeof value.diameter !== 'number' || !Number.isFinite(value.diameter) || value.diameter <= 0)
      throw Error('CAD-Austauschkreis benötigt einen positiven, endlichen Durchmesser (' + value.id + ').');
    return { id: value.id, type: 'circle', center, diameter: value.diameter };
  });
}

function readSketches(source, definitionIds) {
  if (!Array.isArray(source)) throw Error('Skizzen im CAD-Austauschmanifest erfordern eine Liste.');
  const ids = new Set();
  return Array.from(source, (entry, index) => {
    const value = fields(entry, ['id', 'definitionId', 'plane', 'curves'], 'Skizzen, Eintrag ' + (index + 1));
    readId(value.id, 'Ungültige Skizzenkennung im CAD-Austauschmanifest.');
    if (ids.has(value.id)) throw Error('Doppelte Skizzenkennung im CAD-Austauschmanifest (' + value.id + ').');
    if (typeof value.definitionId !== 'string' || !definitionIds.has(value.definitionId))
      throw Error('Unbekannte Definition für CAD-Austauschskizze (' + value.id + ').');
    ids.add(value.id);
    return {
      id: value.id,
      definitionId: value.definitionId,
      plane: readSketchPlane(value.plane, value.id),
      curves: readSketchCurves(value.curves, value.id),
    };
  });
}

function readEntries(source, label, max = MAX_RECORDS) {
  if (!Array.isArray(source)) throw Error(label + ' im CAD-Austauschmanifest erfordern eine Liste.');
  if (source.length > max) throw Error(label + ' im CAD-Austauschmanifest erlauben höchstens ' + max + ' Einträge.');
  return source;
}

function readParameters(source) {
  const ids = new Set();
  return Array.from(readEntries(source, 'Parameter', 500), (entry, index) => {
    const value = fields(entry, ['id', 'name', 'value'], 'Parameter, Eintrag ' + (index + 1)),
      id = readId(value.id, 'Ungültige Parameterkennung im CAD-Austauschmanifest.'),
      name = readName(value.name, 'Ungültiger Parametername im CAD-Austauschmanifest.');
    if (ids.has(id)) throw Error('Doppelte Parameterkennung im CAD-Austauschmanifest (' + id + ').');
    ids.add(id);
    if (typeof value.value !== 'number' || !Number.isFinite(value.value) || value.value <= 0)
      throw Error('CAD-Austauschparameter benötigt einen positiven, endlichen Längenwert (' + id + ').');
    return { id, name, value: value.value };
  });
}

// Profiles are validated as references and closure only. Whether the closed
// loop is simple (no crossings, no repeated vertices) and whether it agrees
// with the STEP solid is decided during CAD reconstruction.
function readProfile(source, sketch, featureId) {
  const label = 'CAD-Austauschprofil (' + featureId + ')',
    curves = new Map(sketch.curves.map((curve) => [curve.id, curve]));
  if (!Array.isArray(source) || (source.length !== 1 && source.length < 3))
    throw Error(label + ' erfordert einen Kreis oder mindestens drei Linien.');
  if (source.length > curves.size) throw Error(label + ' enthält mehr Einträge als vorhandene Skizzenkurven.');
  const ids = Array.from(source, (entry, index) =>
    readId(
      entry,
      'Ungültige Profilkurvenkennung im CAD-Austauschmanifest (' + featureId + ', Eintrag ' + (index + 1) + ').',
    ),
  );
  if (ids.length === 1) {
    const curve = curves.get(ids[0]);
    if (!curve) throw Error('Unbekannte Profilkurve im CAD-Austauschmanifest (' + featureId + ').');
    if (curve.type !== 'circle') throw Error(label + ' mit einem Eintrag erfordert einen Kreis.');
    return ids;
  }
  if (new Set(ids).size !== ids.length)
    throw Error('Doppelte Profilkurve im CAD-Austauschmanifest (' + featureId + ').');
  const lines = ids.map((id) => {
    const curve = curves.get(id);
    if (!curve) throw Error('Unbekannte Profilkurve im CAD-Austauschmanifest (' + featureId + ').');
    if (curve.type !== 'line') throw Error(label + ' erfordert Linien.');
    return curve;
  });
  if (
    lines.some((line, index) => {
      const next = lines[(index + 1) % lines.length];
      return line.end[0] !== next.start[0] || line.end[1] !== next.start[1];
    })
  )
    throw Error(label + ' ist nicht geschlossen.');
  return ids;
}

function readFeatures(source, sketches, definitionIds, parameterIds) {
  const ids = new Set(),
    sketchById = new Map(sketches.map((sketch) => [sketch.id, sketch])),
    extruded = new Set();

  function bindParameter(parameterId, featureId) {
    if (typeof parameterId !== 'string' || !parameterIds.has(parameterId))
      throw Error('Unbekannter CAD-Austauschparameter für Feature (' + featureId + ').');
    return parameterId;
  }

  return Array.from(readEntries(source, 'Features', 500), (entry, index) => {
    const label = 'Features, Eintrag ' + (index + 1);
    if (!entry || typeof entry !== 'object' || !['extrude', 'hole'].includes(entry.type))
      throw Error('Nicht unterstützter Featuretyp im CAD-Austauschmanifest (' + label + ').');
    const type = entry.type,
      value = fields(
        entry,
        type === 'extrude'
          ? ['id', 'definitionId', 'type', 'sketchId', 'profile', 'lengthParameterId']
          : ['id', 'definitionId', 'type', 'sketchId', 'position', 'diameterParameterId', 'extent'],
        label,
      ),
      id = readId(value.id, 'Ungültige Featurekennung im CAD-Austauschmanifest.'),
      sketch = sketchById.get(value.sketchId);
    if (ids.has(id)) throw Error('Doppelte Featurekennung im CAD-Austauschmanifest (' + id + ').');
    ids.add(id);
    if (!definitionIds.has(value.definitionId))
      throw Error('Unbekannte Definition für CAD-Austauschfeature (' + id + ').');
    if (!sketch) throw Error('Unbekannte Skizze für CAD-Austauschfeature (' + id + ').');
    if (sketch.definitionId !== value.definitionId)
      throw Error('CAD-Austauschfeature und CAD-Austauschskizze gehören zu verschiedenen Definitionen (' + id + ').');
    if (type === 'extrude') {
      if (extruded.has(value.definitionId))
        throw Error('CAD-Austauschdefinition erlaubt genau eine Extrusion (' + id + ').');
      const profile = readProfile(value.profile, sketch, id),
        lengthParameterId = bindParameter(value.lengthParameterId, id);
      extruded.add(value.definitionId);
      return {
        id,
        definitionId: value.definitionId,
        type,
        sketchId: value.sketchId,
        profile,
        lengthParameterId,
      };
    }
    if (value.extent !== 'through') throw Error('CAD-Austauschbohrung erlaubt nur die Tiefe "through" (' + id + ').');
    if (!extruded.has(value.definitionId))
      throw Error('CAD-Austauschbohrung benötigt eine vorangehende Extrusion (' + id + ').');
    return {
      id,
      definitionId: value.definitionId,
      type,
      sketchId: value.sketchId,
      position: readCoordinates(value.position, 2, 'Position der CAD-Austauschbohrung ' + id),
      diameterParameterId: bindParameter(value.diameterParameterId, id),
      extent: value.extent,
    };
  });
}

function readJointLimits(source, jointId, kind) {
  const value = fields(source, ['min', 'max'], 'Grenzen des CAD-Austauschgelenks ' + jointId),
    limit = kind === 'revolute' ? MAX_ANGLE : MAX_TRAVEL;
  if (
    typeof value.min !== 'number' ||
    typeof value.max !== 'number' ||
    !Number.isFinite(value.min) ||
    !Number.isFinite(value.max)
  )
    throw Error('CAD-Austauschgelenk benötigt endliche Grenzen (' + jointId + ').');
  if (value.min > value.max)
    throw Error('CAD-Austauschgelenk benötigt geordnete Grenzen mit min <= max (' + jointId + ').');
  if (Math.abs(value.min) > limit || Math.abs(value.max) > limit)
    throw Error('CAD-Austauschgelenk überschreitet den zulässigen Bewegungsbereich (' + jointId + ').');
  return { min: value.min, max: value.max };
}

// A v2 limit has one finite side, one open side or both sides open. Open sides
// are stored explicitly as null, so a reader never has to guess a default.
function readJointLimitsV2(source, jointId, kind) {
  const value = fields(source, ['min', 'max'], 'Grenzen des CAD-Austauschgelenks ' + jointId),
    limit = kind === 'revolute' ? MAX_ANGLE : MAX_TRAVEL;
  for (const side of ['min', 'max']) {
    const bound = value[side];
    if (bound === null) continue;
    if (typeof bound !== 'number' || !Number.isFinite(bound))
      throw Error('CAD-Austauschgelenk benötigt je Grenze einen endlichen Wert oder null (' + jointId + ').');
    if (Math.abs(bound) > limit)
      throw Error('CAD-Austauschgelenk überschreitet den zulässigen Bewegungsbereich (' + jointId + ').');
  }
  if (value.min !== null && value.max !== null && value.min > value.max)
    throw Error('CAD-Austauschgelenk benötigt geordnete Grenzen mit min <= max (' + jointId + ').');
  return { min: value.min, max: value.max };
}

// World matrices use the same homogeneous convention as the frames: X/Y/Z in
// columns 0/1/2, translation in column 3 and [0,0,0,1] as the last row. Group
// matrices must stay rigid; a scaled or sheared matrix cannot be rebuilt.
function readWorldTransform(source, groupId) {
  const message = 'Ungültige Weltmatrix der CAD-Austauschgruppe (' + groupId + ').';
  if (!Array.isArray(source) || source.length !== 4) throw Error(message);
  const matrix = Array.from(source, (row) => {
    if (!Array.isArray(row) || row.length !== 4 || !row.every((value) => Number.isFinite(value))) throw Error(message);
    return [...row];
  });
  if (![0, 0, 0, 1].every((expected, index) => Math.abs(matrix[3][index] - expected) <= AXIS_TOLERANCE))
    throw Error('Die Weltmatrix der CAD-Austauschgruppe benötigt die letzte Zeile [0,0,0,1] (' + groupId + ').');
  const columns = [0, 1, 2].map((column) => [matrix[0][column], matrix[1][column], matrix[2][column]]);
  for (const column of columns)
    if (Math.abs(Math.hypot(...column) - 1) > MATRIX_TOLERANCE)
      throw Error('Die Weltmatrix der CAD-Austauschgruppe benötigt Einheitsvektoren (' + groupId + ').');
  for (const [first, second] of [
    [0, 1],
    [0, 2],
    [1, 2],
  ])
    if (
      Math.abs(columns[first].reduce((sum, value, index) => sum + value * columns[second][index], 0)) > MATRIX_TOLERANCE
    )
      throw Error('Die Weltmatrix der CAD-Austauschgruppe benötigt senkrechte Achsen (' + groupId + ').');
  if (
    Math.abs(
      columns[0][0] * (columns[1][1] * columns[2][2] - columns[1][2] * columns[2][1]) -
        columns[0][1] * (columns[1][0] * columns[2][2] - columns[1][2] * columns[2][0]) +
        columns[0][2] * (columns[1][0] * columns[2][1] - columns[1][1] * columns[2][0]) -
        1,
    ) > MATRIX_TOLERANCE
  )
    throw Error('Die Weltmatrix der CAD-Austauschgruppe muss starr mit Determinante +1 sein (' + groupId + ').');
  return matrix;
}

// A v2 group names one exported leaf and the positive distance to its group
// ancestor. The pair (anchor, levels) identifies exactly one path, so the same
// pair twice is a duplicate. Whether the depth fits the STEP tree is checked by
// the shared package reader, which owns that tree.
function readGroups(source, occurrenceIds) {
  if (!Array.isArray(source)) throw Error('Gruppen im CAD-Austauschmanifest erfordern eine Liste.');
  if (source.length > MAX_RECORDS)
    throw Error('Gruppen im CAD-Austauschmanifest erlauben höchstens ' + MAX_RECORDS + ' Einträge.');
  const ids = new Set(),
    paths = new Set();
  return Array.from(source, (entry, index) => {
    const label = 'Gruppen, Eintrag ' + (index + 1),
      value = fields(entry, ['id', 'anchorOccurrenceId', 'ancestorLevels', 'worldTransform'], label),
      id = readId(value.id, 'Ungültige Gruppenkennung im CAD-Austauschmanifest.');
    if (ids.has(id)) throw Error('Doppelte Gruppenkennung im CAD-Austauschmanifest (' + id + ').');
    if (occurrenceIds.has(id)) throw Error('CAD-Austauschgruppe und Blatt benötigen getrennte Kennungen (' + id + ').');
    ids.add(id);
    if (typeof value.anchorOccurrenceId !== 'string' || !occurrenceIds.has(value.anchorOccurrenceId))
      throw Error('Unbekannter Gruppenanker im CAD-Austauschmanifest (' + id + ').');
    if (!Number.isSafeInteger(value.ancestorLevels) || value.ancestorLevels < 1)
      throw Error('CAD-Austauschgruppe benötigt eine positive ganzzahlige Ankertiefe (' + id + ').');
    const path = value.anchorOccurrenceId + '\u0000' + value.ancestorLevels;
    if (paths.has(path)) throw Error('Doppelter Gruppenpfad im CAD-Austauschmanifest (' + id + ').');
    paths.add(path);
    return {
      id,
      anchorOccurrenceId: value.anchorOccurrenceId,
      ancestorLevels: value.ancestorLevels,
      worldTransform: readWorldTransform(value.worldTransform, id),
    };
  });
}

// The screw drive is a pure coupling record: it references one revolute and one
// prismatic joint by ID and never derives anything from names.
function readScrewDrives(source, joints) {
  if (!Array.isArray(source)) throw Error('Schraubantriebe im CAD-Austauschmanifest erfordern eine Liste.');
  if (source.length > MAX_JOINTS)
    throw Error('Schraubantriebe im CAD-Austauschmanifest erlauben höchstens ' + MAX_JOINTS + ' Einträge.');
  const byId = new Map(joints.map((joint) => [joint.id, joint])),
    ids = new Set(),
    usedRotary = new Set(),
    usedLinear = new Set();
  return Array.from(source, (entry, index) => {
    const label = 'Schraubantriebe, Eintrag ' + (index + 1),
      value = fields(entry, ['id', 'rotaryJointId', 'linearJointId', 'leadMmPerTurn', 'direction'], label),
      id = readId(value.id, 'Ungültige Antriebskennung im CAD-Austauschmanifest.'),
      rotary = byId.get(value.rotaryJointId),
      linear = byId.get(value.linearJointId);
    if (ids.has(id)) throw Error('Doppelte Antriebskennung im CAD-Austauschmanifest (' + id + ').');
    ids.add(id);
    if (!rotary) throw Error('Unbekanntes Drehgelenk für CAD-Austauschschraubantrieb (' + id + ').');
    if (!linear) throw Error('Unbekanntes Schubgelenk für CAD-Austauschschraubantrieb (' + id + ').');
    if (rotary.kind !== 'revolute')
      throw Error('CAD-Austauschschraubantrieb benötigt ein Drehgelenk als rotaryJointId (' + id + ').');
    if (linear.kind !== 'prismatic')
      throw Error('CAD-Austauschschraubantrieb benötigt ein Schubgelenk als linearJointId (' + id + ').');
    if (rotary.id === linear.id)
      throw Error('CAD-Austauschschraubantrieb benötigt zwei verschiedene Gelenke (' + id + ').');
    if (usedRotary.has(rotary.id))
      throw Error('CAD-Austauschgelenk wird von mehreren Antrieben referenziert (' + rotary.id + ').');
    if (usedLinear.has(linear.id))
      throw Error('CAD-Austauschgelenk wird von mehreren Antrieben referenziert (' + linear.id + ').');
    usedRotary.add(rotary.id);
    usedLinear.add(linear.id);
    if (typeof value.leadMmPerTurn !== 'number' || !Number.isFinite(value.leadMmPerTurn) || value.leadMmPerTurn <= 0)
      throw Error('CAD-Austauschschraubantrieb benötigt eine positive, endliche Steigung (' + id + ').');
    if (value.direction !== 1 && value.direction !== -1)
      throw Error('CAD-Austauschschraubantrieb benötigt die Richtung +1 oder -1 (' + id + ').');
    return {
      id,
      rotaryJointId: rotary.id,
      linearJointId: linear.id,
      leadMmPerTurn: value.leadMmPerTurn,
      direction: value.direction,
    };
  });
}

// The fixed base is optional for a v2 package without drives. Once present it
// is validated like an endpoint, and a non-fixed joint child is moved.
function readFixedBase(source, endpointIds, joints) {
  const id = readId(source, 'Ungültige feste Basis im CAD-Austauschmanifest.');
  if (!endpointIds.has(id)) throw Error('Unbekannte feste Basis im CAD-Austauschmanifest (' + id + ').');
  if (joints.some((joint) => joint.kind !== 'fixed' && joint.childOccurrenceId === id))
    throw Error('Die feste Basis im CAD-Austauschmanifest ist bewegt (' + id + ').');
  return id;
}

// Joints describe design intent only. Closed chains and several joints on one
// occurrence stay valid here; whether a mechanism can be rebuilt is decided
// during reconstruction. A joint may not connect an endpoint to itself.
function readJointRecords(source, endpointIds, labels, limits) {
  const ids = new Set();
  let fixed = 0, moving = 0;
  const max = CAD_JOINT_LIMITS.fixed + CAD_JOINT_LIMITS.moving;
  return Array.from(readEntries(source, 'Gelenke', max), (entry, index) => {
    const label = 'Gelenke, Eintrag ' + (index + 1);
    if (!entry || typeof entry !== 'object' || !JOINT_KINDS.includes(entry.kind))
      throw Error('Nicht unterstützte Gelenkart im CAD-Austauschmanifest (' + label + ').');
    if (entry.kind === 'fixed') {
      if (++fixed > CAD_JOINT_LIMITS.fixed) throw Error('Austauschmanifest erlaubt höchstens ' + CAD_JOINT_LIMITS.fixed + ' feste Verbindungen.');
    } else if (++moving > CAD_JOINT_LIMITS.moving)
      throw Error('Austauschmanifest erlaubt höchstens 256 bewegliche Gelenke.');
    const kind = entry.kind,
      value = fields(
        entry,
        [
          'id',
          'name',
          'kind',
          'parentOccurrenceId',
          'childOccurrenceId',
          'parentFrame',
          'childFrame',
          ...(kind === 'fixed' ? [] : ['limits']),
        ],
        label,
      ),
      id = readId(value.id, 'Ungültige Gelenkkennung im CAD-Austauschmanifest.'),
      name = readName(value.name, 'Ungültiger Gelenkname im CAD-Austauschmanifest.');
    if (ids.has(id)) throw Error('Doppelte Gelenkkennung im CAD-Austauschmanifest (' + id + ').');
    ids.add(id);
    if (typeof value.parentOccurrenceId !== 'string' || !endpointIds.has(value.parentOccurrenceId))
      throw Error(labels.parent + ' für CAD-Austauschgelenk (' + id + ').');
    if (typeof value.childOccurrenceId !== 'string' || !endpointIds.has(value.childOccurrenceId))
      throw Error(labels.child + ' für CAD-Austauschgelenk (' + id + ').');
    if (value.parentOccurrenceId === value.childOccurrenceId)
      throw Error('CAD-Austauschgelenk benötigt ' + labels.same + ' (' + id + ').');
    const joint = {
      id,
      name,
      kind,
      parentOccurrenceId: value.parentOccurrenceId,
      childOccurrenceId: value.childOccurrenceId,
      parentFrame: readJointFrame(value.parentFrame, id, 'Eltern'),
      childFrame: readJointFrame(value.childFrame, id, 'Kind'),
    };
    return kind === 'fixed' ? joint : { ...joint, limits: limits(value.limits, id, kind) };
  });
}

function readJoints(source, occurrenceIds) {
  return readJointRecords(
    source,
    occurrenceIds,
    { parent: 'Unbekanntes Elternvorkommen', child: 'Unbekanntes Kindvorkommen', same: 'zwei verschiedene Vorkommen' },
    readJointLimits,
  );
}

function readMotionJoints(source, endpointIds) {
  return readJointRecords(
    source,
    endpointIds,
    { parent: 'Unbekannter Elternendpunkt', child: 'Unbekannter Kindendpunkt', same: 'zwei verschiedene Endpunkte' },
    readJointLimitsV2,
  );
}

/** Validate and copy the part of the manifest that binds solid geometry. */
export function validateCadExchangeParts(source) {
  const definitions = readParts(source?.definitions, ['id', 'name'], 'Definitionen'),
    occurrences = readParts(source?.occurrences, ['id', 'name', 'definitionId'], 'Vorkommen'),
    definitionIds = new Set(definitions.map(({ id }) => id)),
    occurrenceIds = new Set(),
    usedDefinitions = new Set();
  if (definitionIds.size !== definitions.length) throw Error('Doppelte Definitionskennung im CAD-Austauschmanifest.');
  for (const { id, definitionId } of occurrences) {
    if (occurrenceIds.has(id)) throw Error('Doppelte Vorkommenskennung im CAD-Austauschmanifest (' + id + ').');
    if (!definitionIds.has(definitionId)) throw Error('Unbekannte Definition für CAD-Austauschvorkommen (' + id + ').');
    occurrenceIds.add(id);
    usedDefinitions.add(definitionId);
  }
  if (usedDefinitions.size !== definitions.length) throw Error('CAD-Austauschdefinition ohne Vorkommen.');
  return { definitions, occurrences };
}

/** Build the manifest header for the requested contract version. Version 1
 * stays a geometry-only shape; version 2 may carry motion sections. Every
 * caller still validates the result before an archive is written. */
export function createCadExchangeManifest(parts, sha256, options = {}) {
  const version = options.version ?? VERSION;
  if (version !== VERSION && version !== MOTION_VERSION) throw Error('Nicht unterstützte CAD-Austauschversion.');
  const manifest = {
    format: FORMAT,
    version,
    units: { ...UNITS },
    coordinates: { ...COORDINATES },
    step: { sha256 },
    definitions: parts.definitions,
    occurrences: parts.occurrences,
  };
  if (version === MOTION_VERSION) {
    for (const key of ['sketches', 'parameters', 'features', 'joints', 'groups', 'screwDrives', 'fixedBaseId'])
      if (Object.hasOwn(options, key)) manifest[key] = options[key];
  } else {
    for (const key of ['groups', 'screwDrives', 'fixedBaseId'])
      if (Object.hasOwn(options, key))
        throw Error('Unbekannter optionaler Bereich im CAD-Austauschpaket (' + key + ').');
  }
  return manifest;
}

function validateCadExchangeManifestV1(source) {
  const value = fields(
      source,
      ['format', 'version', 'units', 'coordinates', 'step', 'definitions', 'occurrences'],
      'Kopf',
      ['sketches', 'parameters', 'features', 'joints'],
    ),
    units = fields(value.units, ['length', 'angle'], 'Einheiten'),
    coordinates = fields(value.coordinates, ['handedness', 'up'], 'Koordinatensystem'),
    step = fields(value.step, ['sha256'], 'STEP');
  if (value.format !== FORMAT) throw Error('Unbekanntes CAD-Austauschformat.');
  if (value.version !== VERSION) throw Error('Nicht unterstützte CAD-Austauschversion.');
  if (units.length !== UNITS.length || units.angle !== UNITS.angle)
    throw Error('Nicht unterstützte CAD-Austauscheinheiten.');
  if (coordinates.handedness !== COORDINATES.handedness || coordinates.up !== COORDINATES.up)
    throw Error('Nicht unterstütztes CAD-Austauschkoordinatensystem.');
  if (typeof step.sha256 !== 'string' || !SHA256.test(step.sha256))
    throw Error('CAD-Austauschmanifest benötigt eine SHA-256-Prüfsumme für STEP.');
  const parts = validateCadExchangeParts(value),
    manifest = createCadExchangeManifest(parts, step.sha256),
    definitionIds = new Set(parts.definitions.map(({ id }) => id)),
    sketches = Object.hasOwn(value, 'sketches') ? readSketches(value.sketches, definitionIds) : null,
    parameters = Object.hasOwn(value, 'parameters') ? readParameters(value.parameters) : null,
    features = Object.hasOwn(value, 'features')
      ? readFeatures(value.features, sketches ?? [], definitionIds, new Set((parameters ?? []).map(({ id }) => id)))
      : null,
    joints = Object.hasOwn(value, 'joints')
      ? readJoints(value.joints, new Set(parts.occurrences.map(({ id }) => id)))
      : null;
  if (sketches) manifest.sketches = sketches;
  if (parameters) manifest.parameters = parameters;
  if (features) manifest.features = features;
  if (joints) manifest.joints = joints;
  return manifest;
}

/** Version 2 adds assembly groups and the screw-drive coupling. Joint
 * endpoints may name an exported leaf or a registered group, and the group
 * set must cover every referenced group. */
function validateCadExchangeManifestV2(source) {
  const value = fields(
      source,
      ['format', 'version', 'units', 'coordinates', 'step', 'definitions', 'occurrences'],
      'Kopf',
      ['sketches', 'parameters', 'features', 'joints', 'groups', 'screwDrives', 'fixedBaseId'],
    ),
    units = fields(value.units, ['length', 'angle'], 'Einheiten'),
    coordinates = fields(value.coordinates, ['handedness', 'up'], 'Koordinatensystem'),
    step = fields(value.step, ['sha256'], 'STEP');
  if (value.format !== FORMAT) throw Error('Unbekanntes CAD-Austauschformat.');
  if (value.version !== MOTION_VERSION) throw Error('Nicht unterstützte CAD-Austauschversion.');
  if (units.length !== UNITS.length || units.angle !== UNITS.angle)
    throw Error('Nicht unterstützte CAD-Austauscheinheiten.');
  if (coordinates.handedness !== COORDINATES.handedness || coordinates.up !== COORDINATES.up)
    throw Error('Nicht unterstütztes CAD-Austauschkoordinatensystem.');
  if (typeof step.sha256 !== 'string' || !SHA256.test(step.sha256))
    throw Error('CAD-Austauschmanifest benötigt eine SHA-256-Prüfsumme für STEP.');
  const parts = validateCadExchangeParts(value),
    manifest = createCadExchangeManifest(parts, step.sha256, { version: MOTION_VERSION }),
    definitionIds = new Set(parts.definitions.map(({ id }) => id)),
    occurrenceIds = new Set(parts.occurrences.map(({ id }) => id)),
    groups = Object.hasOwn(value, 'groups') ? readGroups(value.groups, occurrenceIds) : null,
    endpointIds = new Set([...occurrenceIds, ...(groups ?? []).map(({ id }) => id)]),
    sketches = Object.hasOwn(value, 'sketches') ? readSketches(value.sketches, definitionIds) : null,
    parameters = Object.hasOwn(value, 'parameters') ? readParameters(value.parameters) : null,
    features = Object.hasOwn(value, 'features')
      ? readFeatures(value.features, sketches ?? [], definitionIds, new Set((parameters ?? []).map(({ id }) => id)))
      : null,
    joints = Object.hasOwn(value, 'joints') ? readMotionJoints(value.joints, endpointIds) : null,
    screwDrives = Object.hasOwn(value, 'screwDrives') ? readScrewDrives(value.screwDrives, joints ?? []) : null;
  if (groups) manifest.groups = groups;
  if (sketches) manifest.sketches = sketches;
  if (parameters) manifest.parameters = parameters;
  if (features) manifest.features = features;
  if (joints) manifest.joints = joints;
  if (screwDrives) manifest.screwDrives = screwDrives;
  if (Object.hasOwn(value, 'fixedBaseId'))
    manifest.fixedBaseId = readFixedBase(value.fixedBaseId, endpointIds, joints ?? []);
  else if (screwDrives?.length)
    throw Error('CAD-Austauschmanifest benötigt für den Schraubantrieb eine feste Basis (fixedBaseId).');
  return manifest;
}

export function validateCadExchangeManifest(source) {
  const version = source && typeof source === 'object' ? source.version : undefined;
  if (version === MOTION_VERSION) return validateCadExchangeManifestV2(source);
  if (version !== undefined && version !== VERSION) throw Error('Nicht unterstützte CAD-Austauschversion.');
  return validateCadExchangeManifestV1(source);
}

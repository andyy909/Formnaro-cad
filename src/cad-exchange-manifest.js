const FORMAT = 'formnaro-cad-exchange',
  VERSION = 1,
  UNITS = Object.freeze({ length: 'mm', angle: 'rad' }),
  COORDINATES = Object.freeze({ handedness: 'right', up: '+Z' }),
  MAX_RECORDS = 500,
  AXIS_TOLERANCE = 1e-9,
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

function readSketchPlane(source, sketchId) {
  const label = 'Bezugsebene der CAD-Austauschskizze ' + sketchId,
    value = fields(source, ['origin', 'xAxis', 'yAxis'], label),
    origin = readCoordinates(value.origin, 3, 'Ursprung der CAD-Austauschskizze ' + sketchId),
    xAxis = readCoordinates(value.xAxis, 3, 'X-Achse der CAD-Austauschskizze ' + sketchId),
    yAxis = readCoordinates(value.yAxis, 3, 'Y-Achse der CAD-Austauschskizze ' + sketchId);
  if (Math.abs(Math.hypot(...xAxis) - 1) > AXIS_TOLERANCE || Math.abs(Math.hypot(...yAxis) - 1) > AXIS_TOLERANCE)
    throw Error('CAD-Austauschbezugsebene benötigt Einheitsachsen (' + sketchId + ').');
  if (Math.abs(xAxis[0] * yAxis[0] + xAxis[1] * yAxis[1] + xAxis[2] * yAxis[2]) > AXIS_TOLERANCE)
    throw Error('CAD-Austauschbezugsebene benötigt senkrechte Achsen (' + sketchId + ').');
  // The normal is xAxis × yAxis. Unit, perpendicular axes make it unit length,
  // so consumers derive it without normalising or storing another field.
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

function readEntries(source, label) {
  if (!Array.isArray(source)) throw Error(label + ' im CAD-Austauschmanifest erfordern eine Liste.');
  if (source.length > MAX_RECORDS)
    throw Error(label + ' im CAD-Austauschmanifest erlauben höchstens ' + MAX_RECORDS + ' Einträge.');
  return source;
}

function readParameters(source) {
  const ids = new Set();
  return Array.from(readEntries(source, 'Parameter'), (entry, index) => {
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

  return Array.from(readEntries(source, 'Features'), (entry, index) => {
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

export function createCadExchangeManifest(parts, sha256) {
  return {
    format: FORMAT,
    version: VERSION,
    units: { ...UNITS },
    coordinates: { ...COORDINATES },
    step: { sha256 },
    definitions: parts.definitions,
    occurrences: parts.occurrences,
  };
}

export function validateCadExchangeManifest(source) {
  const value = fields(
      source,
      ['format', 'version', 'units', 'coordinates', 'step', 'definitions', 'occurrences'],
      'Kopf',
      ['sketches', 'parameters', 'features'],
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
      : null;
  if (sketches) manifest.sketches = sketches;
  if (parameters) manifest.parameters = parameters;
  if (features) manifest.features = features;
  return manifest;
}

// Gesamtmaß eines ausgewählten Rechtecks: Das Zeichnen bleibt in
// resizeDrawnShape. Hier werden der festgehaltene Eckpunkt, die Nachbargeometrie
// und vorhandene Formelbindungen geprüft, bevor die neue Kontur zurückgeht.
import { sketchLiteral } from './sketch-constraints-data.js';
import { resizeDrawnShape } from './sketch-draw-dimensions.js';

const TOLERANCE = 1e-7;
const MINIMUM = 0.01;
const MAXIMUM = 10000;

const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= TOLERANCE;
// profilePrimitive legt Rechtecke immer als unten, rechts, oben, links ab.
const sides = (min, max) => [
  [min, [max[0], min[1]]],
  [[max[0], min[1]], max],
  [max, [min[0], max[1]]],
  [[min[0], max[1]], min],
];
const corners = (min, max) => [min, [max[0], min[1]], max, [min[0], max[1]]];

function measure(key, value) {
  if (key !== 'x' && key !== 'y') throw Error('Rechteck: Gesamtmaß x oder y wählen.');
  if (!Number.isFinite(value) || value < MINIMUM || value > MAXIMUM)
    throw Error(
      `Maß muss zwischen ${MINIMUM.toLocaleString('de-DE')} und ${MAXIMUM.toLocaleString('de-DE')} mm liegen.`,
    );
}

// Die alte Grundform wird weiterhin über ihre Mittellinien-Maße bearbeitet.
// Nur eine unveränderte Version-1-Rechteckskizze besitzt diesen Mittelpunkt.
function legacyRectangle(sketch) {
  if (sketch?.version !== 1 || sketch.kind !== 'rectangle')
    throw Error('Ohne Seitenkennungen ist nur die unveränderte alte Rechteck-Grundform bearbeitbar.');
}

function profileRectangle(sketch, target, data) {
  if (![2, 3, 4].includes(sketch?.version) || sketch.kind !== 'profile')
    throw Error('Das ausgewählte Rechteck gehört nicht zu einem Profil.');
  const { ids, direction } = target;
  if (
    !Array.isArray(ids) ||
    ids.length !== 4 ||
    new Set(ids).size !== 4 ||
    !ids.every((id) => typeof id === 'string' && id)
  )
    throw Error('Vier Rechteckseiten in der üblichen Umlaufrichtung erforderlich.');
  if (!Array.isArray(direction) || direction.length !== 2 || !direction.every((sign) => sign === 1 || sign === -1))
    throw Error('Richtung vom festgehaltenen zum bewegten Eckpunkt fehlt.');
  const elements = ids.map((id) => data?.geometry?.elements?.find((element) => element.id === id));
  if (elements.some((element) => !element || element.type !== 'line'))
    throw Error('Die ausgewählten Rechteckseiten sind nicht mehr verfügbar.');
  const xs = elements.flatMap((element) => [element.start[0], element.end[0]]),
    ys = elements.flatMap((element) => [element.start[1], element.end[1]]),
    min = [Math.min(...xs), Math.min(...ys)],
    max = [Math.max(...xs), Math.max(...ys)],
    expected = sides(min, max);
  if (
    elements.some(
      (element, index) => !near(element.start, expected[index][0]) || !near(element.end, expected[index][1]),
    )
  )
    throw Error('Die Seiten liegen nicht im üblichen Rechteck-Umlaufssinn (unten, rechts, oben, links).');
  if (max[0] - min[0] <= TOLERANCE || max[1] - min[1] <= TOLERANCE)
    throw Error('Die ausgewählten Seiten bilden kein Rechteck.');
  const loop = sketch.loops?.find(
    (candidate) => candidate.elements?.length === ids.length && ids.every((id) => candidate.elements.includes(id)),
  );
  if (!loop || loop.elements.some((id, index) => id !== ids[index]))
    throw Error('Die Seiten bilden keine Rechteckkontur in der üblichen Umlaufrichtung.');
  const stored = ids.map((id) => sketch.elements?.find((element) => element.id === id));
  if (stored.some((element) => !element)) throw Error('Eine der Rechteckseiten fehlt in der Skizze.');
  if (
    stored.some((element) =>
      ['start', 'end'].some(
        (field) =>
          !Array.isArray(element[field]) ||
          element[field].length !== 2 ||
          !element[field].every(sketchLiteral),
      ),
    )
  )
    throw Error('Formelgebundene Rechteckseite: keine stille Überschreibung; die Formel der Seite bearbeiten.');
  return { ids, direction, elements, min, max };
}

export function resizeSelectedRectangle(sketch, target, data, key, value) {
  if (!target || target.shape !== 'rectangle') throw Error('Ein ausgewähltes Rechteck erforderlich.');
  measure(key, value);
  if (target.ids == null) {
    legacyRectangle(sketch);
    return resizeDrawnShape(sketch, target, data, key, value);
  }

  const { ids, direction, elements, min, max } = profileRectangle(sketch, target, data),
    oldSize = { x: max[0] - min[0], y: max[1] - min[1] },
    fixed = direction.map((sign, axis) => elements[sign < 0 ? 2 : 0].start[axis]),
    next = { ...oldSize, [key]: value },
    moving = fixed.map((coordinate, axis) => coordinate + direction[axis] * (axis === 0 ? next.x : next.y)),
    nextMin = [Math.min(fixed[0], moving[0]), Math.min(fixed[1], moving[1])],
    nextMax = [Math.max(fixed[0], moving[0]), Math.max(fixed[1], moving[1])],
    nextSides = sides(nextMin, nextMax);

  // Ein Nachbarelement am bewegten Eckpunkt ist eine geometrische Bindung, die
  // der Zeichenweg sonst stillschweigend abreißen würde.
  const affected = new Set(ids),
    moved = corners(min, max).filter(
      (corner) => !corners(nextMin, nextMax).some((nextCorner) => near(corner, nextCorner)),
    );
  for (const element of data.geometry.elements) {
    if (affected.has(element.id) || element.type === 'circle') continue;
    for (const field of ['start', 'end'])
      if (Array.isArray(element[field]) && moved.some((corner) => near(element[field], corner)))
        throw Error('Geometriebindung: Nachbargeometrie hängt am bewegten Eckpunkt und würde abreißen.');
  }

  const result = resizeDrawnShape(sketch, target, data, key, value),
    resized = ids.map((id) => result.elements?.find((element) => element.id === id));
  if (
    resized.some(
      (element, index) =>
        !element || !near(element.start, nextSides[index][0]) || !near(element.end, nextSides[index][1]),
    )
  )
    throw Error('Das Rechteck ließ sich nicht am festgehaltenen Eckpunkt ändern.');

  // Nachbarbohrungen, weitere Konturen und Bedingungen bleiben unverändert.
  for (const element of sketch.elements)
    if (
      !affected.has(element.id) &&
      JSON.stringify(result.elements.find((candidate) => candidate.id === element.id)) !== JSON.stringify(element)
    )
      throw Error('Nachbargeometrie wurde verändert.');
  if (JSON.stringify(result.loops) !== JSON.stringify(sketch.loops)) throw Error('Konturen wurden verändert.');
  if (sketch.version >= 3 && JSON.stringify(result.constraints) !== JSON.stringify(sketch.constraints))
    throw Error('Bedingungen wurden verändert.');
  return result;
}

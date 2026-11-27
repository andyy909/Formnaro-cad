const MM_DECIMALS = 6;

function fail(message) {
  throw Error(`SVG-Profil: ${message}`);
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function readBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') fail('Grenzen {x, y, width, height} fehlen.');
  const { x, y, width, height } = bounds;
  if (![x, y, width, height].every(finite))
    fail('Grenzen brauchen endliche Zahlen für x, y, width und height.');
  if (!(width > 0) || !(height > 0)) fail('Grenzen brauchen eine positive Breite und Höhe.');
  return { x, y, width, height };
}

function readPoint(point, label) {
  if (!Array.isArray(point) || point.length !== 2 || !point.every(finite))
    fail(`${label} braucht einen Punkt [x, y] aus endlichen Zahlen.`);
  return [point[0], point[1]];
}

function samePoint(left, right, tolerance) {
  return Math.hypot(left[0] - right[0], left[1] - right[1]) <= tolerance;
}

function assertInsideBounds(point, bounds, tolerance, label) {
  const [x, y] = point;
  if (
    x < bounds.x - tolerance ||
    x > bounds.x + bounds.width + tolerance ||
    y < bounds.y - tolerance ||
    y > bounds.y + bounds.height + tolerance
  )
    fail(`${label} liegt außerhalb der Grenzen.`);
}

function readLoops(loops, bounds) {
  if (!Array.isArray(loops) || !loops.length) fail('Mindestens eine Kontur (loops) ist erforderlich.');
  const tolerance = 1e-6 * Math.max(1, bounds.width, bounds.height);
  let outerCount = 0;
  const contours = loops.map((loop, loopIndex) => {
    const loopLabel = `Kontur ${loopIndex + 1}`;
    if (!loop || typeof loop !== 'object') fail(`${loopLabel} ist kein Objekt.`);
    const { role, entities } = loop;
    if (role !== 'outer' && role !== 'hole') fail(`${loopLabel} braucht die Rolle "outer" oder "hole".`);
    if (role === 'outer') outerCount += 1;
    if (!Array.isArray(entities) || !entities.length)
      fail(`${loopLabel} braucht mindestens einen Konturzug.`);
    const segments = entities.map((entity, entityIndex) => {
      const segmentLabel = `${loopLabel}, Konturzug ${entityIndex + 1}`;
      if (!entity || typeof entity !== 'object') fail(`${segmentLabel} ist kein Objekt.`);
      if (entity.type !== 'line')
        fail(
          `${segmentLabel}: Nicht unterstützter Typ ${JSON.stringify(entity.type)}. ` +
            'In diesem Schritt sind nur Linien möglich; Kreise und Bögen folgen in B2.',
        );
      const start = readPoint(entity.start, `${segmentLabel} (start)`),
        end = readPoint(entity.end, `${segmentLabel} (end)`);
      if (samePoint(start, end, tolerance)) fail(`${segmentLabel} hat keine Länge.`);
      assertInsideBounds(start, bounds, tolerance, `${segmentLabel} (start)`);
      assertInsideBounds(end, bounds, tolerance, `${segmentLabel} (end)`);
      return { start, end };
    });
    for (let index = 1; index < segments.length; index += 1)
      if (!samePoint(segments[index - 1].end, segments[index].start, tolerance))
        fail(`${loopLabel} ist nicht geschlossen: Konturzug ${index} endet nicht am Start des nächsten.`);
    if (!samePoint(segments[segments.length - 1].end, segments[0].start, tolerance))
      fail(`${loopLabel} ist nicht geschlossen: Ende und Start fallen nicht zusammen.`);
    return { role, segments };
  });
  if (!outerCount) fail('Mindestens eine Außenkontur (role: "outer") ist erforderlich.');
  return contours;
}

function formatMm(value) {
  if (!Number.isFinite(value)) fail('Maß liegt außerhalb des Zahlenbereichs.');
  const rounded = Math.round(value * 10 ** MM_DECIMALS) / 10 ** MM_DECIMALS;
  if (rounded === 0) return '0';
  const text = String(rounded);
  if (!/e/i.test(text)) return text;
  return rounded.toFixed(MM_DECIMALS).replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * Serialises validated, closed line contours as an unfilled millimetre SVG.
 * CAD millimetres use Y up; the returned SVG uses local coordinates with Y
 * down, so bounds {x, y, width, height} map onto viewBox "0 0 width height".
 */
export function cadProfileSvg({ loops, bounds } = {}) {
  const frame = readBounds(bounds),
    contours = readLoops(loops, frame),
    toX = (value) => formatMm(value - frame.x),
    toY = (value) => formatMm(frame.y + frame.height - value),
    width = formatMm(frame.width),
    height = formatMm(frame.height);
  const paths = contours.map(({ role, segments }) => {
    const d =
      `M${toX(segments[0].start[0])} ${toY(segments[0].start[1])}` +
      segments
        .slice(0, -1)
        .map((segment) => ` L${toX(segment.end[0])} ${toY(segment.end[1])}`)
        .join('') +
      ' Z';
    return `<path data-role="${role}" d="${d}" fill="none" stroke="#000000" stroke-width="0.25"/>`;
  });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" ` +
    `viewBox="0 0 ${width} ${height}">\n  ${paths.join('\n  ')}\n</svg>`
  );
}

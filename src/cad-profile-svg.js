const MM_DECIMALS = 6;
const TWO_PI = Math.PI * 2;
const ANGLE_TOLERANCE = 1e-9;

function fail(message) {
  throw Error(`SVG-Profil: ${message}`);
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function readBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') fail('Grenzen {x, y, width, height} fehlen.');
  const { x, y, width, height } = bounds;
  if (![x, y, width, height].every(finite)) fail('Grenzen brauchen endliche Zahlen für x, y, width und height.');
  if (!(width > 0) || !(height > 0)) fail('Grenzen brauchen eine positive Breite und Höhe.');
  return { x, y, width, height };
}

function readPoint(point, label) {
  if (!Array.isArray(point) || point.length !== 2 || !point.every(finite))
    fail(`${label} braucht einen Punkt [x, y] aus endlichen Zahlen.`);
  return [point[0], point[1]];
}

function readRadius(entity, label) {
  if (!finite(entity.radius)) fail(`${label} braucht einen endlichen Radius.`);
  if (!(entity.radius > 0)) fail(`${label} braucht einen positiven Radius.`);
  if (formatMm(entity.radius) === '0') fail(`${label} hat einen für die SVG-Ausgabe zu kleinen Radius.`);
  return entity.radius;
}

function readAngle(value, label) {
  if (!finite(value)) fail(`${label} braucht einen endlichen Winkel in Radiant.`);
  return value;
}

function samePoint(left, right, tolerance) {
  return Math.hypot(left[0] - right[0], left[1] - right[1]) <= tolerance;
}

function pointAt(center, radius, angle) {
  return [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)];
}

function normalizeAngle(angle) {
  const wrapped = angle % TWO_PI;
  return wrapped < 0 ? wrapped + TWO_PI : wrapped;
}

function angleDistance(left, right) {
  const delta = Math.abs(normalizeAngle(left - right));
  return Math.min(delta, TWO_PI - delta);
}

function onArc(angle, start, sweep) {
  if (sweep > 0) {
    const offset = normalizeAngle(angle - start);
    return offset <= sweep + ANGLE_TOLERANCE || TWO_PI - offset <= ANGLE_TOLERANCE;
  }
  const backward = normalizeAngle(start - angle);
  return backward <= -sweep + ANGLE_TOLERANCE || TWO_PI - backward <= ANGLE_TOLERANCE;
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

function assertCircleInside(center, radius, bounds, tolerance, label) {
  assertInsideBounds([center[0] - radius, center[1] - radius], bounds, tolerance, `${label} (Umriss)`);
  assertInsideBounds([center[0] + radius, center[1] + radius], bounds, tolerance, `${label} (Umriss)`);
}

function assertArcInside(center, radius, start, sweep, bounds, tolerance, label) {
  assertInsideBounds(pointAt(center, radius, start), bounds, tolerance, `${label} (start)`);
  assertInsideBounds(pointAt(center, radius, start + sweep), bounds, tolerance, `${label} (end)`);
  for (const angle of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2])
    if (onArc(angle, start, sweep))
      assertInsideBounds(pointAt(center, radius, angle), bounds, tolerance, `${label} (Bogen)`);
}

function readLine(entity, label, bounds, tolerance) {
  const start = readPoint(entity.start, `${label} (start)`),
    end = readPoint(entity.end, `${label} (end)`);
  if (samePoint(start, end, tolerance)) fail(`${label} hat keine Länge.`);
  assertInsideBounds(start, bounds, tolerance, `${label} (start)`);
  assertInsideBounds(end, bounds, tolerance, `${label} (end)`);
  return { kind: 'line', start, end };
}

function readCircle(entity, label, bounds, tolerance) {
  const center = readPoint(entity.center, `${label} (center)`),
    radius = readRadius(entity, label);
  assertCircleInside(center, radius, bounds, tolerance, label);
  const anchor = [center[0] + radius, center[1]];
  return { kind: 'circle', center, radius, start: anchor, end: anchor };
}

function readArc(entity, label, bounds, tolerance) {
  const center = readPoint(entity.center, `${label} (center)`),
    radius = readRadius(entity, label),
    startAngle = readAngle(entity.start, `${label} (start)`),
    endAngle = readAngle(entity.end, `${label} (end)`),
    sweep = readAngle(entity.sweep, `${label} (sweep)`);
  if (!(Math.abs(sweep) > ANGLE_TOLERANCE)) fail(`${label} hat keinen Bogen (sweep ist 0).`);
  if (!(Math.abs(sweep) < TWO_PI - ANGLE_TOLERANCE))
    fail(`${label} braucht 0 < |sweep| < 2π; ein Vollkreis ist type "circle".`);
  if (angleDistance(endAngle, startAngle + sweep) > ANGLE_TOLERANCE)
    fail(`${label}: end passt nicht zu start + sweep.`);
  assertArcInside(center, radius, startAngle, sweep, bounds, tolerance, label);
  return {
    kind: 'arc',
    center,
    radius,
    sweep,
    start: pointAt(center, radius, startAngle),
    end: pointAt(center, radius, endAngle),
  };
}

function readSegment(entity, label, bounds, tolerance) {
  if (!entity || typeof entity !== 'object') fail(`${label} ist kein Objekt.`);
  if (entity.type === 'line') return readLine(entity, label, bounds, tolerance);
  if (entity.type === 'circle') return readCircle(entity, label, bounds, tolerance);
  if (entity.type === 'arc') return readArc(entity, label, bounds, tolerance);
  fail(
    `${label}: Nicht unterstützter Typ ${JSON.stringify(entity.type)}. ` +
      'Unterstützt sind "line", "circle" und "arc".',
  );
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
    if (!Array.isArray(entities) || !entities.length) fail(`${loopLabel} braucht mindestens einen Konturzug.`);
    const segments = entities.map((entity, entityIndex) =>
      readSegment(entity, `${loopLabel}, Konturzug ${entityIndex + 1}`, bounds, tolerance),
    );
    if (segments.length > 1 && segments.some((segment) => segment.kind === 'circle'))
      fail(`${loopLabel} mischt einen Kreis mit weiteren Konturzügen; ein Kreis braucht eine eigene Kontur.`);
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
 * Serialises validated, closed contours as an unfilled millimetre SVG.
 * CAD millimetres use Y up; the returned SVG uses local coordinates with Y
 * down, so bounds {x, y, width, height} map onto viewBox "0 0 width height".
 *
 * Contour entities are "line" {start, end}, "circle" {center, radius} and
 * "arc" {center, radius, start, end, sweep}. Arc angles are radians measured
 * from +X in CAD orientation (Y up), and the signed sweep selects direction
 * and size: positive turns counter-clockwise, |sweep| > π draws the large arc.
 * Circles and arcs become analytic path arcs, never <circle> or <ellipse>.
 */
export function cadProfileSvg({ loops, bounds } = {}) {
  const frame = readBounds(bounds),
    contours = readLoops(loops, frame),
    toX = (value) => formatMm(value - frame.x),
    toY = (value) => formatMm(frame.y + frame.height - value),
    width = formatMm(frame.width),
    height = formatMm(frame.height);
  const arcCommand = (end, radius, sweep) => {
    // Mirroring Y flips the visual turn, so a positive CAD sweep becomes SVG sweep-flag 0.
    const largeArc = Math.abs(sweep) > Math.PI + ANGLE_TOLERANCE ? 1 : 0,
      sweepFlag = sweep > 0 ? 0 : 1;
    return ` A${formatMm(radius)} ${formatMm(radius)} 0 ${largeArc} ${sweepFlag} ${toX(end[0])} ${toY(end[1])}`;
  };
  const segmentCommand = (segment) => {
    if (segment.kind === 'line') return ` L${toX(segment.end[0])} ${toY(segment.end[1])}`;
    return arcCommand(segment.end, segment.radius, segment.sweep);
  };
  const pathData = (segments) => {
    if (segments.length === 1 && segments[0].kind === 'circle') {
      const { center, radius } = segments[0],
        right = [center[0] + radius, center[1]],
        left = [center[0] - radius, center[1]];
      return (
        `M${toX(right[0])} ${toY(right[1])}` +
        arcCommand(left, radius, Math.PI) +
        arcCommand(right, radius, Math.PI) +
        ' Z'
      );
    }
    // The closing "Z" draws the last line itself, so only a trailing arc needs an explicit command.
    const drawn = segments.slice(0, -1).map(segmentCommand);
    if (segments[segments.length - 1].kind === 'arc') drawn.push(segmentCommand(segments[segments.length - 1]));
    return `M${toX(segments[0].start[0])} ${toY(segments[0].start[1])}` + drawn.join('') + ' Z';
  };
  const paths = contours.map(
    ({ role, segments }) =>
      `<path data-role="${role}" d="${pathData(segments)}" fill="none" stroke="#000000" stroke-width="0.25"/>`,
  );
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" ` +
    `viewBox="0 0 ${width} ${height}">\n  ${paths.join('\n  ')}\n</svg>`
  );
}

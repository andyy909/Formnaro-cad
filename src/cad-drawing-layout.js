// Paper placement is independent of world placement. Keep the centre of the
// entire projected view at its paper anchor without moving any source curve.
function point(value) {
  if (!Array.isArray(value) || value.length !== 2 || value.some((v) => !Number.isFinite(v)))
    throw Error('Ungültiger Zeichnungsbezug.');
  return value;
}
function scale(value) {
  if (!Number.isFinite(value) || value <= 0) throw Error('Ungültiger Zeichnungsmaßstab.');
  return value;
}
export function cadDrawingProjectionCenter(projection) {
  if (!projection) return [0, 0];
  const min = point(projection.bounds?.min),
    max = point(projection.bounds?.max);
  if (max.some((v, k) => v < min[k])) throw Error('Ungültige Zeichnungsgrenzen.');
  return min.map((v, k) => (v + max[k]) / 2);
}
export function cadDrawingUpdatedPosition(position, previousProjection, nextProjection, paperScale) {
  point(position);
  scale(paperScale);
  if (!nextProjection) throw Error('Die neue Zeichnungsprojektion fehlt.');
  const previous = cadDrawingProjectionCenter(previousProjection),
    next = cadDrawingProjectionCenter(nextProjection);
  return [position[0] + (previous[0] - next[0]) * paperScale, position[1] + (next[1] - previous[1]) * paperScale];
}
export function cadDrawingRescaledPosition(position, projection, previousScale, nextScale) {
  point(position);
  scale(previousScale);
  scale(nextScale);
  const center = cadDrawingProjectionCenter(projection),
    difference = previousScale - nextScale;
  return [position[0] + center[0] * difference, position[1] - center[1] * difference];
}
export function cadDrawingNewViewPosition(viewCount, paperSize) {
  if (!Number.isInteger(viewCount) || viewCount < 0) throw Error('Ungültige Anzahl der Zeichnungsansichten.');
  const [width, height] = point(paperSize);
  if (width < 100 || height < 100) throw Error('Das Zeichnungsblatt ist zu klein.');
  if (viewCount === 3) return [165, 145];
  const rows = Math.max(1, Math.floor((height - 65 - 55) / 65) + 1);
  return [Math.max(40, Math.min(width - 40, 55 + (viewCount % 3) * 75)), 55 + (Math.floor(viewCount / 3) % rows) * 65];
}

// Keep the three orthographic views aligned, with room for dimensions between
// them and around the page frame. The bottom 40 mm include the title block.
export const CAD_DRAWING_SCALES = [
  0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000,
];

export function canArrangeCadDrawing(sheet) {
  return (
    sheet.views.length === 3 &&
    !sheet.annotations.length &&
    !sheet.partsList &&
    ['front', 'top', 'side'].every((kind) =>
      sheet.views.some((v) => v.kind === kind && v.projection && v.scale === undefined),
    )
  );
}

export function arrangeCadDrawing(sheet, paperSize, preferredScale = sheet.scale) {
  if (!canArrangeCadDrawing(sheet)) return false;
  const [width, height] = point(paperSize),
    [front, top, side] = ['front', 'top', 'side'].map((kind) => sheet.views.find((v) => v.kind === kind)),
    span = (view, axis) => view.projection.bounds.max[axis] - view.projection.bounds.min[axis],
    left = Math.max(span(front, 0), span(top, 0)),
    right = span(side, 0),
    upper = Math.max(span(front, 1), span(side, 1)),
    lower = span(top, 1),
    gap = 22,
    availableWidth = width - 2 * 18,
    availableHeight = height - 18 - 48,
    fits = (s) => (left + right) * s + gap <= availableWidth && (upper + lower) * s + gap <= availableHeight,
    next = fits(scale(preferredScale))
      ? preferredScale
      : CAD_DRAWING_SCALES.findLast((s) => s < preferredScale && fits(s));
  if (!next) return false;

  const x = (width - right * next - gap) / 2,
    y = (height - 30 - lower * next - gap) / 2;
  for (const v of sheet.views) {
    const center = [
      v === side ? x + ((left + right) * next) / 2 + gap : x,
      v === top ? y + ((upper + lower) * next) / 2 + gap : y,
    ];
    v.position = cadDrawingUpdatedPosition(center, null, v.projection, next);
  }
  sheet.scale = next;
  return true;
}

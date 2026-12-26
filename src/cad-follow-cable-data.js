// Storage validation deliberately has no dependency on the live scene. An
// orphaned lead can still be opened, diagnosed and removed after a part edit.
const properties = [
  'id',
  'name',
  'leftId',
  'rightId',
  'startLocal',
  'endLocal',
  'diameter',
  'bendRadius',
  'clearance',
  'length',
  'direction',
  'color',
];
export function cableError(message) {
  throw Object.assign(Error(message), { code: 'FOLLOW_CABLE_INVALID' });
}
export function checkCablePoint(point, limit = 100000) {
  if (
    !Array.isArray(point) ||
    point.length !== 3 ||
    ![0, 1, 2].every((k) => Number.isFinite(point[k]) && Math.abs(point[k]) <= limit)
  )
    cableError('Drei endliche Leitungskoordinaten im Arbeitsbereich angeben.');
  return point;
}
function label(value) {
  return (
    typeof value === 'string' &&
    value.trim().length &&
    value.length <= 200 &&
    !Array.from(value).some((c) => c.charCodeAt(0) < 32)
  );
}
export function cableSize(value, min, max, key) {
  if (!Number.isFinite(value) || value < min || value > max)
    cableError(key + ' muss zwischen ' + min + ' und ' + max + ' mm liegen.');
  return value;
}
export function validateFollowCableDefinition(definition) {
  if (
    !definition ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(definition)) ||
    Object.keys(definition).some((k) => !properties.includes(k))
  )
    cableError('Ungültige Felder für die mitlaufende Leitung.');
  const d = definition;
  if (![d.id, d.name, d.leftId, d.rightId].every(label)) cableError('Ungültige Kennung oder ungültiger Leitungsname.');
  if (d.leftId === d.rightId) cableError('Zwei unterschiedliche Anschlussteile wählen.');
  checkCablePoint(d.startLocal, 1e9);
  checkCablePoint(d.endLocal, 1e9);
  if (Math.hypot(...checkCablePoint(d.direction)) < 1e-8) cableError('Eine Bogenrichtung ungleich Null angeben.');
  cableSize(d.diameter, 0.1, 250, 'Durchmesser');
  cableSize(d.length, 0.01, 100000, 'Leitungslänge');
  cableSize(d.bendRadius, 0.1, 3000, 'Biegeradius');
  cableSize(d.clearance, 0, 1000, 'Spiel');
  if (d.bendRadius <= d.diameter / 2) cableError('Der Biegeradius muss größer als der halbe Durchmesser sein.');
  if (typeof d.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(d.color)) cableError('Leitungsfarbe als #RRGGBB angeben.');
  return d;
}

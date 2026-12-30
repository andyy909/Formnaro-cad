import snapshot from './purchase-index.json' with { type: 'json' };
import inspected from './purchase-inspections.json' with { type: 'json' };
// Immutable data only. No URLs or code from a project file enter the downloader.
export const libraryLabels = { step: 'STEP.parts', freecad: 'FreeCAD Library', mosrac: 'Mosrac', local: 'Formnaro' };
export const libraryCategories = {
  electronics: 'Elektronik',
  'power-transmission': 'Kraftübertragung',
  fastener: 'Verbindungselemente',
  stock: 'Halbzeuge',
  'mechanical-hardware': 'Mechanik',
  motion: 'Bewegungstechnik',
  spacer: 'Distanzstücke',
  'cad-helper': 'CAD-Hilfen',
  enclosure: 'Gehäuse',
  thermal: 'Kühlung',
  profile: 'Profile',
  pin: 'Stifte',
  freecad: 'Sonstige Bauteile',
};
export const futureLibraries = [
  { id: 'bolts', kind: 'parametric', source: 'https://github.com/boltsparts/boltsparts', enabled: false },
  { id: 'bd_warehouse', kind: 'parametric', source: 'https://github.com/build123d/bd_warehouse', enabled: false },
];
const category = (group, text) => {
  if (/frameless|cubemars_ri|cubemars_ro|\/motors\//i.test(text)) return 'motor';
  if (/leaderdrive|reducer|gearbox/i.test(text)) return 'gear';
  if (group !== 'freecad') return group;
  if (/bearings/i.test(text)) return 'bearing';
  if (/fasteners/i.test(text)) return 'fastener';
  if (/electronics|electrical/i.test(text)) return 'electronics';
  if (/profiles/i.test(text)) return 'profile';
  if (/chains|sprocket|gear/i.test(text)) return 'power-transmission';
  if (/servos/i.test(text)) return 'actuator';
  return group;
};
let index;
export function libraryIndex(inflate) {
  if (index) return index;
  const rows = JSON.parse(
    new TextDecoder().decode(inflate(Uint8Array.from(atob(snapshot.data), (c) => c.charCodeAt(0)))),
  );
  const map = new Map();
  for (const [id, path, title, group, family, maker, downloadBytes, checksum, diameter, length, bore] of rows) {
    const provider = id.startsWith('fc-') ? 'freecad' : 'step';
    const label = libraryLabels[provider];
    const item = {
      id,
      provider,
      path,
      downloadBytes,
      checksum,
      category: category(group, path + ' ' + family),
      series: family,
      title,
      partNumber: path
        .split('/')
        .pop()
        .replace(/\.st(?:e)?p$/i, '')
        .slice(0, 120),
      manufacturer: maker || label,
      quality: 'Bibliotheksmodell',
    };
    if (Number.isFinite(diameter)) item.diameter = diameter;
    if (Number.isFinite(length)) item.length = length;
    if (Number.isFinite(bore)) item.bore = bore;
    map.set(id, item);
  }
  for (const [key, d] of Object.entries(snapshot.motors)) {
    const series = key.slice(0, -2),
      title = 'Mosrac ' + key.toUpperCase();
    map.set(d.id, {
      id: d.id,
      manufacturer: 'Mosrac',
      provider: 'mosrac',
      series: series.toUpperCase(),
      category: 'motor',
      title,
      partNumber: key.toUpperCase(),
      downloadBytes: d.size,
      quality: 'Hersteller-STEP',
      checksum: d.stepSHA256,
    });
  }
  for (const item of map.values()) {
    const report = inspected[item.id];
    if (report?.checksum === item.checksum && report.axis && report.clearanceMm > 0) {
      item.inspection = report;
      item.diameter = report.diameterMm;
      item.length = report.lengthMm;
      item.bore = report.clearanceMm;
    }
    Object.freeze(item);
  }
  index = map;
  return map;
}
export function libraryLinks(item) {
  const { provider, path, checksum, downloadBytes } = item;
  if (provider === 'mosrac') {
    const direct = snapshot.motors[item.id.slice(7)];
    const portal =
      'https://www.mosrac.com/products/frameless-direct-drive-torque-motors/' +
      item.series.toLowerCase() +
      '-series.html';
    return { portal, direct, reference: 'Mosrac · Herstellerdatei zur lokalen Verwendung' };
  }
  if (provider === 'freecad') {
    const part = path.split('/').map(encodeURIComponent).join('/');
    return {
      portal: 'https://github.com/FreeCAD/FreeCAD-library/blob/' + snapshot.freecad + '/' + part,
      direct: {
        url: 'https://raw.githubusercontent.com/FreeCAD/FreeCAD-library/' + snapshot.freecad + '/' + part,
        entry: path.split('/').pop(),
        size: downloadBytes,
        blob: checksum,
      },
      reference:
        'FreeCAD Library · CC BY 3.0 · jeweilige Autoren laut Dateihistorie nennen · https://creativecommons.org/licenses/by/3.0/',
    };
  }
  if (provider === 'step')
    return {
      portal: 'https://www.step.parts/parts/' + path,
      direct: {
        url:
          'https://media.githubusercontent.com/media/earthtojake/step.parts/' +
          snapshot.step +
          '/catalog/step/' +
          path +
          '.step',
        entry: path + '.step',
        size: downloadBytes,
        stepSHA256: checksum,
      },
      reference:
        'STEP.parts · Lizenz je Datei prüfen · https://github.com/earthtojake/step.parts/blob/' +
        snapshot.step +
        '/THIRD_PARTY_NOTICES.md',
    };
  throw Error('Unbekannte Quelle.');
}

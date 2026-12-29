import { gunzipSync } from 'fflate';
import { libraryIndex, libraryLinks, libraryCategories, libraryLabels } from '../backend/purchase-library.mjs';
import sources from '../backend/purchase-sources.json' with { type: 'json' };
import { cadGeometryDigest } from './cad-geometry-digest.js';
import { partSurfaceDigest } from './cad-part-properties.js';
// Local engineering records. All linear dimensions are mm. A segmented
// envelope is never evidence for a seat tolerance or an internal mechanism.
const fha =
  'https://harmonicdrive.de/fileadmin/Downloads/Produkte/Projektierungsanleitungen/PA_FHA_C_D_1015762_11_2019_V03.pdf';
const shg = 'https://harmonicdrive.de/fileadmin/Downloads/Produkte/Kataloge/Harmonic_Drive_Getriebe_DE_1053521.pdf';
const tbm = 'https://www.kollmorgen.com/sites/default/files/2024-02/TBM2G-KM_SG_00396_RevA_EN.pdf';
const ru = 'https://www.thk.ru/cataloguespdf/382E_CrossRollerRing.pdf';
export const categories = {
  actuator: 'Komplettantriebe',
  motor: 'Motoren',
  gear: 'Getriebe',
  bearing: 'Lager',
  gearmotor: 'Getriebemotoren',
  ...libraryCategories,
};
const circle = (count, pcd, thread, bore) => ({ count, pcd, thread, bore });
const products = [];
function add(family, rows) {
  for (const row of rows) {
    const item = { quality: 'Maßmodell', ...family, ...row, checked: '2026-12-28' };
    item.id = item.partNumber;
    const source = sources[item.provider];
    item.cad = source.portal;
    item.downloadBytes = source.direct?.id === item.id ? source.direct.size : null;
    products.push(Object.freeze(item));
  }
}
add(
  {
    category: 'actuator',
    manufacturer: 'Harmonic Drive',
    series: 'FHA-25C',
    source: fha + '#page=14',
    reference: '1015762 V03 · S. 9–10, 14, 32, 59',
    provider: 'fha',
    diameter: 155,
    bodyDiameter: 122,
    bore: 32,
    length: 115,
    massG: 4300,
    bearing: true,
    housing: circle(8, 142, 'M6', 6.6),
    output: circle(8, 74, 'M6', 6),
    note: 'C1024 ohne Bremse, radialer Kabelabgang. Stecker und Leitung außerhalb der Hülle. Flanschdicke, axiale Staffelung und Bohrungstiefen schematisch. Nennweiten ohne Gewindegänge.',
    interface: 'FHA-25C-H-C1024',
  },
  [
    [50, 42, 151, 90],
    [100, 86, 233, 45],
    [160, 102, 261, 28],
  ].map(([ratio, stallNm, peakNm, rpm]) => ({
    partNumber: 'FHA-25C-' + ratio + '-H-C1024',
    ratio,
    stallNm,
    peakNm,
    rpm,
  })),
);
add(
  {
    category: 'motor',
    manufacturer: 'Kollmorgen',
    series: 'TBM2G-076',
    source: tbm + '#page=32',
    reference: 'KM_SG_00396 Rev A · S. 28–29, 32',
    provider: 'tbm',
    diameter: 76.04,
    bore: 38,
    rpm: 8000,
    bearing: false,
    voltage: 48,
    note: 'Gehäuseloser Motor. Maximale Einbauhülle, Rotortrennung schematisch. Wicklung A als Datenreferenz. Dauermoment bei 60 K Wicklungserwärmung mit Kühlkörper. Masse geschätzt laut Hersteller. Bestelloptionen offen.',
  },
  [
    ['08', 18.59, 14.76, 236, 0.7, 2.23],
    ['13', 23.09, 19.26, 321, 0.93, 3.42],
    ['26', 36.69, 32.86, 596, 1.6, 5.56],
  ].map(([n, length, rotorLength, massG, continuousNm, peakNm]) => ({
    partNumber: 'TBM2G-076' + n,
    length,
    rotorLength,
    massG,
    continuousNm,
    peakNm,
    interface: 'TBM2G-076' + n,
  })),
);
add(
  {
    category: 'gear',
    manufacturer: 'Harmonic Drive',
    series: 'SHG-25-2UH',
    source: shg + '#page=115',
    reference: '1053521 · PDF-S. 111, 115 · Abb. 2.6.7',
    provider: 'shg',
    diameter: 115,
    length: 55.5,
    bore: 29,
    massG: 2100,
    bearing: true,
    housing: circle(12, 102, 'M4', 4.5),
    output: circle(16, 77, 'M4', 4),
    note: 'Standardausführung mit Kreuzrollenlager. Hülle und Lochkreise, axialer Aufbau vereinfacht. Keine zweite Abtriebsstütze vorausgesetzt. Nenndrehmoment gemäß Hersteller, Spitze wiederholbar.',
    interface: 'SHG-25-2UH',
  },
  [
    [50, 51, 127],
    [100, 87, 204],
    [160, 87, 229],
  ].map(([ratio, ratedNm, repeatedPeakNm]) => ({
    partNumber: 'SHG-25-' + ratio + '-2UH',
    ratio,
    ratedNm,
    repeatedPeakNm,
  })),
);
add(
  {
    category: 'bearing',
    manufacturer: 'THK',
    series: 'RU',
    source: ru + '#page=18',
    reference: 'Cross-Roller Ring Series 382E · PDF-S. 18–19',
    provider: 'ru',
    note: 'Kreuzrollenlager. Ringtrennung am Rollenteilkreis schematisch. Durchgangslöcher ohne Senkungen. Dichtung, Vorspannung und Genauigkeitsklasse offen.',
  },
  [
    [42, 20, 70, 12, 290, 7.35, 8.35, 41.5, 6, 28, 57, 3, 3.4],
    [66, 35, 95, 15, 620, 17.5, 22.3, 66, 8, 45, 83, 4, 4.5],
    [85, 55, 120, 15, 1000, 20.3, 29.5, 85, 8, 65, 105, 5, 5.5],
  ].map(([n, bore, diameter, length, massG, dynamicKN, staticKN, pitch, count, inside, outside, m, d]) => ({
    partNumber: 'RU' + n,
    bore,
    diameter,
    length,
    massG,
    dynamicKN,
    staticKN,
    pitch,
    interface: 'RU' + n,
    housing: circle(count, outside, 'M' + m, d),
    output: circle(count, inside, 'M' + m, m),
  })),
);
add(
  {
    manufacturer: 'Pololu',
    provider: 'pololu',
    category: 'gearmotor',
    series: '37D',
    quality: 'Datenblatt',
    source: 'https://www.pololu.com/product/4745/specs',
    reference: 'Pololu #4745 · 37D · 12 V',
    diameter: 37,
    length: 57,
    shaftDiameter: 6,
    massG: 195,
    ratio: 102.08,
    voltage: 12,
    note: 'Ohne Encoder. Gehäuselänge ohne Welle und Kontakte. Die Herstellerdatei gilt für mehrere Untersetzungen. Ein starrer Körper, keine simulierte Wellenbewegung.',
  },
  [{ partNumber: 'Pololu-4745' }],
);
// Geometry of the brake variants uses distinct interfaces to avoid swapping
// a longer body into a place designed around the unbraked model.
add(
  {
    category: 'actuator',
    manufacturer: 'Harmonic Drive',
    provider: 'fha',
    bearing: true,
    brake: true,
    ratio: 160,
    source: fha + '#page=32',
    reference: '1015762 V03 · S. 12–17, 32, 36, 59',
    note: 'C1024 mit Haltebremse. Motoranschluss radial. Hüllmodell mit vereinfachter Staffelung, ohne Stecker und Gewindegänge.',
  },
  [
    [17, 128, 106, 18, 115.5, 3200, 30, 64, 78, 30, 6, 118, 6, 60, 5, 72, 12, 8],
    [25, 155, 122, 32, 134.5, 5100, 102, 261, 157, 28, 8, 142, 8, 74, 6, 85, 15, 10],
    [32, 175, 128, 35, 155.5, 7600, 232, 453, 240, 25, 12, 162, 16, 95, 6, 111, 16, 12],
  ].map(
    ([
      size,
      diameter,
      bodyDiameter,
      bore,
      length,
      massG,
      stallNm,
      peakNm,
      brakeNm,
      rpm,
      nh,
      ph,
      no,
      po,
      m,
      outputDiameter,
      flangeLength,
      outputLength,
    ]) => ({
      partNumber: 'FHA-' + size + 'C-160-H-C1024-B',
      series: 'FHA-' + size + 'C',
      interface: 'FHA-' + size + 'C-H-C1024-B',
      diameter,
      bodyDiameter,
      bore,
      length,
      massG,
      stallNm,
      peakNm,
      brakeNm,
      rpm,
      outputDiameter,
      flangeLength,
      outputLength,
      housing: circle(nh, ph, 'M' + m, m === 5 ? 5.5 : 6.6),
      output: circle(no, po, 'M' + m, m),
    }),
  ),
);
add(
  {
    category: 'actuator',
    manufacturer: 'Harmonic Drive',
    series: 'FHA-14C Mini',
    provider: 'mini',
    source: 'https://harmonicdrive.de/de/produkte/servoantriebe-mit-hohlwelle/fha-c-mini',
    reference: '1018855 V05 · Tab. 16.1, 28.1, S. 47 · D200',
    note: 'Mini D200-E ohne Bremse. Runde Einbauhülle statt quadratischer Flanschkontur. Kabellage und Stufen schematisch.',
    interface: 'FHA-14C-D200-E',
    bearing: true,
    brake: false,
    diameter: 100,
    bodyDiameter: 74,
    bore: 13.5,
    length: 66,
    outputDiameter: 52.5,
    flangeLength: 10,
    outputLength: 8,
    housing: circle(4, 88, 'M5', 5.5),
    output: circle(6, 44, 'M5', 5),
  },
  [{ partNumber: 'FHA-14C-100-D200-E', ratio: 100, stallNm: 6.8, peakNm: 28, rpm: 60, massG: 1200 }],
);
export const purchaseCatalog = Object.freeze(products);
export function originalStep(item, digest) {
  if (item.checksum) return item.provider === 'mosrac' && item.checksum === digest;
  const direct = sources[item.provider].direct;
  return direct?.id === item.id && digest === direct.stepSHA256;
}
export function catalogInfo(id) {
  const p = products.find((v) => v.id === id);
  if (p) return p;
  const row = externalItem(id);
  if (!row) throw Error('Unbekannte Kaufteilvariante.');
  const { reference, portal } = libraryLinks(row);
  return {
    ...row,
    source: portal,
    cad: portal,
    reference,
    checked: '2026-12-29',
    note: row.inspection
      ? 'Geometrie der referenzierten Datei geprüft. Belastbarkeit, Passungen und Beweglichkeit offen.'
      : 'Geometrie vor der Montage prüfen. Keine automatisch angenommenen Gelenke.',
  };
}
function externalItem(id) {
  return typeof id === 'string' && /^(sp-|fc-|mosrac-)/.test(id) ? libraryIndex(gunzipSync).get(id) : null;
}
let merged;
export function libraryCatalog() {
  return (merged ??= Object.freeze([...products, ...libraryIndex(gunzipSync).values()]));
}
export function catalogPage(
  { section = 'all', source = 'all', offset = 0, limit = 40, ...filters } = {},
  entries = new Map(),
  favorites = new Set(),
  focus = null,
) {
  if (
    !['all', 'robot', 'local', 'favorites', 'manufacturers'].includes(section) ||
    !['all', ...Object.keys(libraryLabels)].includes(source) ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw Error('Ungültiger Katalogbereich oder Seitenumfang.');
  let records = libraryCatalog().filter((item) => {
    const origin = item.checksum ? item.provider : 'local';
    if (source !== 'all' && source !== origin) return false;
    return section === 'robot'
      ? !!item.inspection
      : section === 'local'
        ? entries.has(item.id)
        : section === 'favorites'
          ? favorites.has(item.id)
          : section === 'manufacturers'
            ? origin === 'local' || origin === 'mosrac'
            : true;
  });
  if (filters.minBore !== undefined || filters.maxDiameter !== undefined)
    records = records.map((p) => {
      const local = entries.get(p.id);
      const scan = local?.sourceHash === p.checksum && local?.inspection;
      return scan && p.checksum
        ? { ...p, diameter: scan.diameterMm ?? p.diameter, bore: scan.clearanceMm ?? p.bore }
        : p;
    });
  const hits = catalogSearch(filters, records);
  if (focus) {
    const found = hits.findIndex((i) => i.id === focus);
    if (found >= 0) offset = Math.floor(found / limit) * limit;
  }
  return {
    total: hits.length,
    offset,
    nextOffset: offset + limit < hits.length ? offset + limit : null,
    items: hits.slice(offset, offset + limit),
  };
}
const scalar = { type: 'number', minimum: 0, maximum: 1000000 },
  id = { type: 'string', minLength: 1, maxLength: 200 };
const vector = {
  type: 'array',
  minItems: 3,
  maxItems: 3,
  items: { type: 'number', minimum: -100000, maximum: 100000 },
};
const schema = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
const filters = {
  query: { type: 'string', maxLength: 200 },
  manufacturer: { type: 'string', maxLength: 100 },
  category: { enum: Object.keys(categories) },
  maxDiameter: scalar,
  minBore: scalar,
  minRpm: scalar,
  maxMassG: scalar,
  minStallNm: scalar,
  minRatedNm: scalar,
  minContinuousNm: scalar,
  minPeakNm: scalar,
  ratio: scalar,
};
export function catalogSearch(q = {}, records = products) {
  if (!q || Object.getPrototypeOf(q) !== Object.prototype || Object.keys(q).some((k) => !Object.hasOwn(filters, k)))
    throw Error('Ungültiger Katalogfilter.');
  const fields = {
    maxDiameter: 'diameter',
    minBore: 'bore',
    minRpm: 'rpm',
    maxMassG: 'massG',
    minStallNm: 'stallNm',
    minRatedNm: 'ratedNm',
    minContinuousNm: 'continuousNm',
    minPeakNm: 'peakNm',
    ratio: 'ratio',
  };
  for (const [k, v] of Object.entries(q)) {
    if (
      k === 'query' || k === 'manufacturer'
        ? typeof v !== 'string' || v.length > 200
        : k === 'category'
          ? !Object.hasOwn(categories, v)
          : !Number.isFinite(v) || v < 0 || v > 1e6
    )
      throw Error('Ungültiger Katalogfilter ' + k);
  }
  const words = (q.query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const active = Object.entries(fields).filter(([k]) => q[k] !== undefined);
  return records.filter(
    (p) =>
      (!q.manufacturer || p.manufacturer.toLowerCase().includes(q.manufacturer.toLowerCase())) &&
      (!q.category || p.category === q.category) &&
      words.every((w) =>
        [p.id, p.title, p.path, p.manufacturer, p.series, categories[p.category]].join(' ').toLowerCase().includes(w),
      ) &&
      active.every(
        ([key, field]) =>
          q[key] === undefined ||
          (Number.isFinite(p[field]) &&
            (key === 'ratio' ? p[field] === q[key] : key.startsWith('max') ? p[field] <= q[key] : p[field] >= q[key])),
      ),
  );
}
export const catalogSchemas = {
  catalog_search: schema(filters),
  catalog_info: schema({ id }, ['id']),
  catalog_insert: schema(
    { id, pos: vector, axis: vector, as: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' } },
    ['id', 'pos'],
  ),
  catalog_mount: schema({ id, parentId: id, as: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' } }, [
    'id',
    'parentId',
  ]),
  catalog_replace: schema({ id, target: id }, ['id', 'target']),
};
export const purchaseCommands = Object.entries(catalogSchemas)
  .slice(2)
  .map(([op, s]) => ({ ...s, required: ['op', ...s.required], properties: { op: { const: op }, ...s.properties } }));
export function catalogTag(node) {
  const tag = node.metadata?.tags?.find((v) => v.startsWith('purchase1:'));
  if (!tag) return null;
  const [, id, role, owner, source] = tag.split(':');
  const item = products.find((v) => v.id === id) ?? externalItem(id);
  return item && ['base', 'output', 'body', 'component'].includes(role) && owner && ['step', 'model'].includes(source)
    ? { item, role, owner, source }
    : null;
}
function signature(node) {
  if (node.source === 'step') return partSurfaceDigest(node);
  const description = (n) => [
    n.source,
    n.operation,
    n.solid,
    n.recipe,
    n.children?.map((c) => [c.transform, description(c)]),
  ];
  return cadGeometryDigest(
    JSON.stringify(description(node), (_, v) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, v[k]]),
          )
        : v,
    ),
  );
}
export function catalogGeometryMatches(node, count) {
  const marker = node.metadata?.tags?.find((v) => v.startsWith('catalog-shape:'));
  if (!marker || !node.solid || node.kind !== 'cad') return false;
  const [, size, key] = marker.split(':');
  if ((count !== undefined && Number(size) !== count) || key !== signature(node)) return false;
  const m = node.transform;
  for (let a = 0; a < 3; a++)
    for (let b = 0; b <= a; b++) {
      const dot = m[4 * a] * m[4 * b] + m[4 * a + 1] * m[4 * b + 1] + m[4 * a + 2] * m[4 * b + 2];
      if (Math.abs(dot - (a === b ? 1 : 0)) > 1e-7) return false;
    }
  return true;
}
export function identifyPurchase(
  node,
  item,
  role,
  owner,
  source = 'model',
  count = item.category === 'actuator' ? 3 : 2,
  original = false,
) {
  const partNumber = item.partNumber;
  node.metadata = {
    ...node.metadata,
    tags: [
      ...(node.metadata?.tags ?? []).filter((v) => !v.startsWith('purchase1:') && !v.startsWith('catalog-shape:')),
      'catalog-shape:' + count + ':' + signature(node),
      'purchase1:' + item.id + ':' + role + ':' + owner + ':' + source,
    ],
    notes: [
      item.manufacturer + ' ' + partNumber,
      source === 'step'
        ? original
          ? item.checksum && item.provider !== 'mosrac'
            ? 'Bibliotheksdatei · Prüfsumme bestätigt'
            : 'Hersteller-STEP · Datei geprüft · ' + item.cad
          : 'Lokale STEP-Zuordnung durch Nutzer, Herkunft nicht verifiziert'
        : item.quality + ' · ' + item.note,
      item.reference,
      item.source,
      Number.isFinite(item.massG) ? 'Masse laut Katalog ' + item.massG + ' g' : 'Masse unbekannt',
    ].join('\n'),
    partProperties: { ...node.metadata?.partProperties, version: 1, partNumber },
  };
}

export const catalogDescriptions = {
  catalog_favorite: 'Pin or unpin a catalog ID in the local favorites list.',
  catalog_acquire:
    'With explicit user intent, request a pinned original download to this local profile or open the manufacturer portal. No arbitrary URLs, sign-in or model changes.',
  catalog_insert_step:
    'Insert the locally assigned STEP by id, centered at pos in mm, using its source orientation. Requires current revision. Never downloads or invents joints.',
  catalog_search:
    'Search all indexed sources or section robot, manufacturers, favorites or local. Use offset and limit for pages. For robot models bore is a tested minimum. Units mm, g, Nm and rpm. Torque types are separate.',
  catalog_info: 'Read a specific part number, source drawing, rating, dimensions, bolt circles and limitations.',
  catalog_insert:
    'Insert one dimensional assembly directly at the mounting plane pos in mm. Optional axis defaults to +Z. Checked, undoable.',
  catalog_mount:
    'Insert and attach a dimensional assembly at the local +Z bounding face centre of parentId. Check current CAD solids. Verify the bolt pattern separately.',
  catalog_replace:
    'Change a purchase variant of the same interface by root target ID. Preserves connections and position. Direct and undoable.',
};
export const catalogApi = Object.fromEntries(
  Object.entries(catalogSchemas).map(([key, s]) => [
    key,
    key === 'catalog_search' || key === 'catalog_info'
      ? s
      : schema({ ...s.properties, revision: id }, ['revision', ...s.required]),
  ]),
);

catalogApi.catalog_search = schema({
  ...filters,
  section: { type: 'string', enum: ['all', 'robot', 'local', 'favorites', 'manufacturers'] },
  source: { type: 'string', enum: ['all', ...Object.keys(libraryLabels)] },
  offset: { type: 'integer', minimum: 0 },
  limit: { type: 'integer', minimum: 1, maximum: 100 },
});
catalogApi.catalog_favorite = schema({ id, favorite: { type: 'boolean' } }, ['id', 'favorite']);
catalogApi.catalog_acquire = schema({ id, action: { type: 'string', enum: ['portal', 'download'] } }, ['id', 'action']);
catalogApi.catalog_insert_step = schema({ id, revision: id, pos: vector }, ['id', 'revision', 'pos']);

export function purchaseRows(rows, nodes) {
  const groups = new Map(),
    index = new Map(rows.map((r) => [r.id, r]));
  for (const n of nodes) {
    const tag = catalogTag(n);
    if (!tag) continue;
    if (!groups.has(tag.owner)) groups.set(tag.owner, []);
    groups.get(tag.owner).push({ n, tag });
  }
  for (const members of groups.values()) {
    const base = members.find((m) => m.tag.role === 'base');
    const valid =
      base &&
      members.filter((m) => m.tag.role === 'base').length === 1 &&
      members.every(
        ({ n, tag }) =>
          catalogGeometryMatches(n, members.length) &&
          tag.item.id === base.tag.item.id &&
          tag.source === base.tag.source &&
          index.has(n.id) &&
          n.metadata.partProperties?.partNumber === tag.item.partNumber,
      ) &&
      (base.tag.source === 'step' ||
        (members.length === (base.tag.item.category === 'actuator' ? 3 : 2) &&
          members.some((m) => m.tag.role === 'output')));
    if (!valid) {
      for (const { n } of members)
        if (index.has(n.id)) index.get(n.id).status = 'Kaufteil nur teilweise enthalten oder geändert';
      continue;
    }
    const { item, source } = base.tag,
      ids = members.map((m) => m.n.id),
      row = index.get(base.n.id);
    const volumes = ids.map((id) => index.get(id).volumeMm3);
    for (const id of ids) if (id !== base.n.id) index.delete(id);
    Object.assign(row, {
      manufacturer: item.manufacturer,
      partNumber: item.partNumber,
      name: item.manufacturer + ' · ' + (item.title ?? item.id),
      instanceIds: ids,
      definitionId: null,
      recipe: null,
      catalogId: item.id,
      material: null,
      densityGcm3: null,
      volumeMm3: volumes.every(Number.isFinite) ? volumes.reduce((a, b) => a + b, 0) : null,
      massG: item.massG ?? null,
      centerMm: null,
      status:
        (source === 'step' ? 'STEP (lokal)' : 'Maßmodell') +
        (item.massG ? ' · Katalogmasse' : ' · Masse unbekannt') +
        (item.category === 'motor' ? ' (Schätzung)' : '') +
        ' · Schwerpunkt offen',
    });
  }
  return [...index.values()];
}

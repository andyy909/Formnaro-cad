const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

const categories = ['machine', 'process', 'filament'];
const first = value => Array.isArray(value) ? value[0] : value;

async function list(directory) {
  try { return await fs.readdir(directory, { withFileTypes: true }); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function json(file) {
  const info = await fs.lstat(file);
  if (!info.isFile() || info.size > 2 * 1024 * 1024) return null;
  const text = await fs.readFile(file, 'utf8');
  // OrcaSlicer adds an optional generated-file comment after its own JSON.
  return JSON.parse(text.replace(/^\uFEFF/, '').replace(/\r?\n#[\s\S]*$/, ''));
}

function cacheTable(bytes) {
  const entries = [];
  const seen = new Set();
  for (let start = 8; start <= bytes.length - 16; start++) {
    const rawNameLength = bytes.readBigUInt64LE(start - 8);
    if (rawNameLength < 1n || rawNameLength > 250n) continue;
    const nameLength = Number(rawNameLength);
    const pathLengthOffset = start + nameLength;
    if (pathLengthOffset + 8 > bytes.length) continue;
    const name = bytes.toString('utf8', start, pathLengthOffset);
    if (!name.trim() || /[\x00-\x1f]/.test(name)) continue;
    const rawPathLength = bytes.readBigUInt64LE(pathLengthOffset);
    if (rawPathLength < 1n || rawPathLength > 1024n) continue;
    const pathLength = Number(rawPathLength);
    const pathStart = pathLengthOffset + 8;
    const body = pathStart + pathLength;
    if (body > bytes.length) continue;
    const relative = bytes.toString('utf8', pathStart, body);
    if (!relative.endsWith('.json')) continue;
    const parts = relative.split('/');
    if (!categories.includes(parts[0]) ||
        parts.some(part => !part || part === '.' || part === '..' || /[\\:<>|"*?\x00-\x1f]/.test(part))) continue;
    const key = [parts[0], name, relative].join('\0');
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ name, category: parts[0], filename: parts.slice(1).join(path.sep), start, body });
  }
  return entries.sort((a, b) => a.start - b.start);
}

function cacheChoice(entry) {
  if (entry.category === 'machine') return !/^fdm_/i.test(entry.name) && !/common$/i.test(entry.name);
  // Process and filament bases are inherited building blocks, not selectable
  // presets. Vendor presets carry their printer suffix after '@'.
  return entry.name.includes('@') && !/^fdm_/i.test(entry.name);
}

function referencedNames(bytes, from, to, names) {
  const found = new Set();
  for (let start = from; start < to; start++) {
    const rawLength = bytes.readBigUInt64LE(start - 8);
    if (rawLength < 1n || rawLength > 250n) continue;
    const length = Number(rawLength);
    if (start + length > to) continue;
    const value = bytes.toString('utf8', start, start + length);
    if (names.has(value)) found.add(value);
  }
  return found;
}

function nameCompatibility(name, machines) {
  if (!name.includes('@')) return [];
  const normalize = value => value.toLowerCase().replace(/\bnozzle\b/g, '').replace(/[^a-z0-9.]+/g, '');
  const suffix = normalize(name.slice(name.lastIndexOf('@') + 1));
  if (!suffix) return [];
  return machines.filter(machine => {
    const model = normalize(machine);
    return model.includes(suffix) || suffix.includes(model);
  });
}

function cachedProfiles(file, group, bytes) {
  const entries = cacheTable(bytes);
  const names = { machine: new Set(), process: new Set(), filament: new Set() };
  for (const entry of entries) if (cacheChoice(entry)) names[entry.category].add(entry.name);
  const known = new Set([...names.machine, ...names.process, ...names.filament]);
  const records = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (!cacheChoice(entry)) continue;
    const end = entries[index + 1]?.start ?? bytes.length;
    const found = referencedNames(bytes, entry.body + 8, end, known);
    const value = { name: entry.name, type: entry.category, from: 'User', inherits: entry.name, instantiation: 'true' };
    if (entry.category === 'process') {
      // The binary vendor cache does not expose the resolved layer G-code.
      // Orca 2.5 defaults to relative extrusion and rejects a process profile
      // without a per-layer reset. This keeps the synthesized profile valid.
      value.before_layer_change_gcode = 'G92 E0';
      const compatible = [...found].filter(name => names.machine.has(name) && name !== entry.name);
      value.compatible_printers = compatible.length ? compatible : nameCompatibility(entry.name, [...names.machine]);
    } else if (entry.category === 'filament') {
      const compatible = [...found].filter(name => names.machine.has(name) && name !== entry.name);
      value.compatible_printers = compatible.length ? compatible : nameCompatibility(entry.name, [...names.machine]);
    } else {
      const process = [...found].find(name => names.process.has(name));
      const filament = [...found].find(name => names.filament.has(name));
      if (process) value.default_print_profile = process;
      if (filament) value.default_filament_profile = [filament];
    }
    const id = createHash('sha256').update('cache/' + group + '/' + entry.category + '/' + entry.name).digest('hex').slice(0, 20);
    records.push({ id, name: entry.name, category: entry.category, value, group, source: 'cache', filename: entry.filename });
  }
  return records;
}

async function profiles(executable, userDirectory, saved = {}, extraRoots = []) {
  const config = await json(path.join(userDirectory, 'OrcaSlicer.conf')).catch(() => null);
  const executableDirectory = path.dirname(executable);
  const installedCandidates = [
    path.join(executableDirectory, 'resources', 'profiles'),
    path.join(executableDirectory, '..', 'share', 'orca-slicer', 'resources', 'profiles'),
    path.join(executableDirectory, '..', 'share', 'OrcaSlicer', 'resources', 'profiles'),
    path.join(executableDirectory, '..', 'resources', 'profiles'),
    '/usr/share/orca-slicer/resources/profiles',
    '/usr/share/OrcaSlicer/resources/profiles',
    '/opt/OrcaSlicer/resources/profiles',
    ...extraRoots.map(root => path.join(root, 'resources', 'profiles')),
  ];
  let installed = installedCandidates[0];
  for (const candidate of installedCandidates) {
    if ((await fs.lstat(candidate).catch(() => null))?.isDirectory()) { installed = candidate; break; }
  }
  const system = path.join(userDirectory, 'system');
  const user = path.join(userDirectory, 'user');
  const records = new Map();
  const manufacturers = new Map();
  const caches = new Map();

  async function readCategory(directory, group, category, source, relative = '') {
    const entries = await list(path.join(directory, relative));
    await Promise.all(entries.map(async entry => {
      const filename = path.join(relative, entry.name);
      if (entry.isDirectory() && !relative)
        return readCategory(directory, group, category, source, filename);
      if (!entry.isFile() || !filename.endsWith('.json')) return;
      const value = await json(path.join(directory, filename)).catch(() => null);
      if (!value) return;
      const id = createHash('sha256').update([source, group, category, filename].join('/')).digest('hex').slice(0, 20);
      records.set(id, { id, name: value.name, category, value, group, source, filename });
    }));
  }

  async function readGroup(directory, group, source) {
    for (const category of categories) {
      const categoryDirectory = path.join(directory, category);
      if ((await fs.lstat(categoryDirectory).catch(() => null))?.isDirectory())
        await readCategory(categoryDirectory, group, category, source);
    }
  }

  for (const root of [installed, system]) {
    const entries = await list(root);
    for (const item of entries) {
      if (item.isFile() && item.name.endsWith('.opc')) caches.set(item.name, path.join(root, item.name));
    }
    await Promise.all(entries.filter(item => item.isDirectory()).map(item => readGroup(path.join(root, item.name), item.name, 'system')));
    await Promise.all(entries.filter(item => item.isFile() && item.name.endsWith('.json')).map(async item => {
      const value = await json(path.join(root, item.name)).catch(() => null);
      if (value) manufacturers.set(item.name, value);
    }));
  }

  const account = config?.app?.user_id;
  const accountFolders = typeof account === 'string' && /^[\w-]{1,100}$/.test(account)
    ? ['default', account] : ['default'];
  for (const folder of new Set(accountFolders)) {
    const directory = path.join(user, folder);
    if ((await fs.lstat(directory).catch(() => null))?.isDirectory()) await readGroup(directory, folder, 'user');
  }

  // Orca 2.5 stores bundled presets in binary vendor caches. Read the complete
  // cache instead of only the presets named in OrcaSlicer.conf so the dialog
  // offers every compatible profile after the Orca setup wizard. Orca resolves
  // the inherited settings by name from its own cache.
  const configured = Array.isArray(config?.orca_presets) ? config.orca_presets : [config?.orca_presets ?? config?.presets];
  const known = new Set([...records.values()].map(r => r.category + '/' + r.name));
  for (const [cache, file] of caches) {
    const group = path.basename(cache, '.opc');
    if (manufacturers.has(group + '.json')) continue;
    const bytes = await fs.readFile(file);
    for (const record of cachedProfiles(file, group, bytes)) {
      const key = record.category + '/' + record.name;
      if (known.has(key)) continue;
      known.add(key);
      records.set(record.id, record);
    }
  }
  // Older caches may not expose a complete table. Keep the name-based fallback
  // for any preset that is explicitly configured but still missing.
  const wanted = new Map();
  for (const row of configured) for (const category of categories) {
    const name = first(row?.[category]);
    if (typeof name === 'string' && name.trim() && name.length <= 250 && !known.has(category + '/' + name))
      wanted.set(category + '/' + name, { name, category });
  }
  // Vendor cache entries begin with two length-prefixed UTF-8 strings (name,
  // vendor-relative source path). Orca resolves inherited CLI presets by file identity.
  for (const [cache, file] of caches) {
    if (!wanted.size) break;
    const group = path.basename(cache, '.opc');
    if (manufacturers.has(group + '.json')) continue;
    const bytes = await fs.readFile(file);
    for (const [key, { name, category }] of wanted) {
      const query = Buffer.from(name);
      for (let start = bytes.indexOf(query); start >= 0; start = bytes.indexOf(query, start + 1)) {
        const next = start + query.length;
        if (start < 8 || next + 8 > bytes.length || bytes.readBigUInt64LE(start - 8) !== BigInt(query.length)) continue;
        const size = Number(bytes.readBigUInt64LE(next));
        if (size < 1 || size > 1024 || next + 8 + size > bytes.length) continue;
        const relative = bytes.toString('utf8', next + 8, next + 8 + size);
        const parts = relative.split('/');
        if (parts.shift() !== category || !relative.endsWith('.json') ||
            parts.some(part => !part || part === '.' || part === '..' || /[\\:<>|"*?\x00-\x1f]/.test(part))) continue;
        const id = createHash('sha256').update('cache/' + group + '/' + key).digest('hex').slice(0, 20);
        const value = { name, type: category, from: 'User', inherits: name, instantiation: 'true' };
        if (category === 'process') value.before_layer_change_gcode = 'G92 E0';
        if (category !== 'machine') value.compatible_printers = configured.filter(row =>
          first(row?.[category]) === name && typeof row?.machine === 'string').map(row => row.machine);
        records.set(id, { id, name, value, category, source: 'cache', group, filename: path.join(...parts) });
        known.add(key);
        wanted.delete(key);
        break;
      }
    }
  }
  const all = [...records.values()];
  const choices = Object.fromEntries(categories.map(category => [category, all.filter(record =>
    record.category === category && typeof record.name === 'string' && record.name.trim() &&
    record.value.type === category && !path.dirname(record.filename).split(path.sep).includes('base') && (record.source === 'user' || record.value.instantiation === 'true' || record.value.instantiation === true))
    .sort((a, b) => Number(b.source === 'user') - Number(a.source === 'user') || a.name.localeCompare(b.name))]));
  const named = (category, name) => choices[category].find(record => record.name === name);
  const machine = choices.machine.find(record => record.id === saved.machine) ??
    named('machine', config?.presets?.machine) ??
    (choices.machine.length === 1 ? choices.machine[0] : undefined);
  const orcaDefaults = configured.find(row => row?.machine === machine?.name);
  const configuredMachine = machine?.name === (orcaDefaults?.machine || config?.presets?.machine);
  const process = named('process', configuredMachine ? orcaDefaults?.process : undefined) ??
    named('process', machine?.value.default_print_profile);
  const filament = named('filament', configuredMachine ? first(orcaDefaults?.filament) : undefined) ??
    named('filament', first(machine?.value.default_filament_profile));
  const defaults = { machine: machine?.id ?? '', process: process?.id ?? '', filament: filament?.id ?? '' };
  for (const category of ['process', 'filament']) {
    if (choices[category].some(record => record.id === saved[category])) defaults[category] = saved[category];
  }
  return { all, records, choices, defaults, manufacturers, caches };
}

function publicProfiles(snapshot) {
  return Object.fromEntries(categories.map(category => [category, snapshot.choices[category].map(
    ({ id, name, source, value, group }) => ({
      id, name, group, custom: source === 'user',
      ...(category === 'machine' ? {
        defaultProcess: first(value.default_print_profile), defaultFilament: first(value.default_filament_profile),
        parent: value.inherits === name ? undefined : value.inherits,
      } : {
        machines: Array.isArray(value.compatible_printers) ? value.compatible_printers : [],
      }),
    }),
  )]));
}

function migrateKobraBed(record, profile) {
  const edge = profile.bed_exclude_area;
  if (record.source !== 'system' || record.group !== 'Anycubic' ||
      !/^Anycubic Kobra 3 0[.]\d+ nozzle$/.test(record.name) ||
      !Array.isArray(edge) || edge.length !== 16 || profile.bed_exclude_volumes ||
      (Array.isArray(profile.extruder_bed_exclude_volumes) && profile.extruder_bed_exclude_volumes.some(Boolean)) ||
      !edge.every(point => typeof point === 'string' && /^\d+(?:[.]\d+)?x\d+(?:[.]\d+)?$/.test(point))) return false;
  const strips = [0, 4, 8, 12].map(start => edge.slice(start, start + 4));
  const rectangles = strips.every(strip => {
    const coordinates = strip.map(point => point.split('x').map(Number));
    return new Set(coordinates.map(([x]) => x)).size === 2 &&
      new Set(coordinates.map(([, y]) => y)).size === 2 &&
      new Set(coordinates.map(point => point.join(','))).size === 4;
  });
  if (!rectangles) return false;
  // Orca 2.5.1 reads the legacy value as one polygon. Keep every rectangle
  // as a separate full-height collision volume in the isolated profile.
  profile.bed_exclude_volumes = strips.map(strip => strip.join(',')).join('|');
  profile.bed_exclude_area = [];
  return true;
}

async function stageProfiles(snapshot, selection, directory) {
  const system = path.join(directory, 'system');
  const user = path.join(directory, 'user', 'default');
  await fs.mkdir(system, { recursive: true });
  await Promise.all([...snapshot.manufacturers].map(([name, value]) => fs.writeFile(path.join(system, name), JSON.stringify(value))));
  for (const [name, file] of snapshot.caches) {
    if (!snapshot.manufacturers.has(name.slice(0,-4)+'.json')) await fs.copyFile(file,path.join(system,name));
  }
  const files = new Map();
  let migratedKobraBed = false;
  const selected = new Set(Object.values(selection));
  // Cache profiles only need to be materialized when selected. Their inherited
  // definitions stay available in the copied OPC files and in Orca's cache.
  const profiles = snapshot.all
    .filter(record => selected.has(record.id) || record.source !== 'cache')
    .sort((a, b) => Number(selected.has(a.id)) - Number(selected.has(b.id)));
  for (const record of profiles) {
    const folder = record.source !== 'user'
      ? path.join(system, record.group, record.category) : path.join(user, record.category);
    const file = path.join(folder, record.filename);
    await fs.mkdir(path.dirname(file), { recursive: true });
    // Local post-processing scripts are deliberately excluded from print preparation.
    const value = Object.fromEntries(Object.entries(record.value).filter(([key]) =>
      key !== 'post_process' && !/^print_?host(?:_|$)/i.test(key)));
    if (record.id === selection.machine) migratedKobraBed = migrateKobraBed(record, value);
    await fs.writeFile(file, JSON.stringify(value));
    files.set(record.id, file);
  }
  return { paths: categories.map(category => files.get(selection[category])), migratedKobraBed };
}

module.exports = { categories, profiles, publicProfiles, stageProfiles };

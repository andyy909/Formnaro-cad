const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { zipSync, strToU8 } = require('fflate');
const { profiles, publicProfiles, stageProfiles } = require('../backend/orca-profiles.cjs');
const { createOrcaSlicer, readSliceStatistics, sliceSchema } = require('../backend/orca-slicer.cjs');
const { releaseAsset, systemVersion } = require('../backend/orca-portable.cjs');
const { startBridge, registerOrcaSlicer } = require('../backend/api-bridge.cjs');

function fixture(t) {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'formnaro-orca-test-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(root)), parent);
    fs.rmSync(root, { recursive: true, force: true });
  });
  function write(relative, value) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return file;
  }
  return { root, write };
}

test('Discovers Orca defaults and stages inherited preset files without credentials or scripts', async t => {
  const { root, write } = fixture(t);
  const exe = write('Orca/Orca-slicer.exe', '');
  const userDirectory = path.join(root, 'Orca-Config');
  write('Orca-Config/OrcaSlicer.conf', JSON.stringify({ presets: { machine: 'Machine' } }) + '\n# generated');
  write('Orca-Config/system/Vendor.json', { name: 'Vendor' });
  write('Orca-Config/system/Vendor/machine/Machine.json', {
    name: 'Machine', type: 'machine', instantiation: 'true', default_print_profile: 'Process',
    default_filament_profile: ['PLA'], print_host: 'fixture', printhost_apikey: 'fixture',
  });
  write('Orca-Config/system/Vendor/process/Process.json', {
    name: 'Process', type: 'process', instantiation: 'true', inherits: 'Parent',
  });
  const parent = write('Orca-Config/system/Vendor/process/base/Parent.json', {
    name: 'Parent', type: 'process', instantiation: 'false', post_process: ['fixture'],
  });
  write('Orca-Config/system/Vendor/filament/PLA.json', { name: 'PLA', type: 'filament', instantiation: 'true' });
  const catalog = await profiles(exe, userDirectory);
  assert.deepEqual(Object.values(catalog.defaults).map(id => catalog.records.get(id)?.name), ['Machine', 'Process', 'PLA']);
  assert.deepEqual(catalog.choices.process.map(p => p.name), ['Process']);
  const staged = path.join(root, 'stage');
  const { paths: [machine, process] } = await stageProfiles(catalog, catalog.defaults, staged);
  assert.equal(JSON.parse(fs.readFileSync(process)).inherits, 'Parent');
  assert.equal(JSON.parse(fs.readFileSync(machine)).printhost_apikey, undefined);
  assert.equal(JSON.parse(fs.readFileSync(machine)).print_host, undefined);
  assert.equal(JSON.parse(fs.readFileSync(path.join(staged, 'system/Vendor/process/base/Parent.json'))).post_process, undefined);
  assert.deepEqual(JSON.parse(fs.readFileSync(parent)).post_process, ['fixture']);
});

test('A Linux-style binary in bin/ finds the bundled profiles one directory above', async t => {
  const { root, write } = fixture(t);
  const exe = write('bin/orca-slicer', '');
  write('config/OrcaSlicer.conf', JSON.stringify({ presets: { machine: 'Machine' } }));
  write('resources/profiles/Vendor/machine/Machine.json', {
    name: 'Machine', type: 'machine', instantiation: 'true', default_print_profile: 'Process',
    default_filament_profile: ['PLA'],
  });
  write('resources/profiles/Vendor/process/Process.json', { name: 'Process', type: 'process', instantiation: 'true' });
  write('resources/profiles/Vendor/filament/PLA.json', { name: 'PLA', type: 'filament', instantiation: 'true' });
  const catalog = await profiles(exe, path.join(root, 'config'));
  assert.deepEqual(Object.values(catalog.defaults).map(id => catalog.records.get(id)?.name), ['Machine', 'Process', 'PLA']);
});

test('Linux vendor cache profiles reset relative extrusion at each layer', async t => {
  const { root, write } = fixture(t);
  const exe = write('bin/orca-slicer', '');
  write('config/OrcaSlicer.conf', JSON.stringify({
    presets: { machine: 'Cache Machine', process: 'Cache Process', filament: 'Cache Filament' },
  }));
  const entry = (category, name) => {
    const relative = `${category}/${name}.json`;
    const title = Buffer.from(name), pathBytes = Buffer.from(relative);
    const titleLength = Buffer.alloc(8), pathLength = Buffer.alloc(8);
    titleLength.writeBigUInt64LE(BigInt(title.length), 0);
    pathLength.writeBigUInt64LE(BigInt(pathBytes.length), 0);
    return Buffer.concat([titleLength, title, pathLength, pathBytes]);
  };
  const cache = Buffer.concat([
    Buffer.from('vendor'),
    entry('machine', 'Cache Machine'),
    entry('process', 'Cache Process'),
    entry('filament', 'Cache Filament'),
  ]);
  fs.mkdirSync(path.join(root, 'resources', 'profiles'), { recursive: true });
  fs.writeFileSync(path.join(root, 'resources', 'profiles', 'Vendor.opc'), cache);
  const catalog = await profiles(exe, path.join(root, 'config'));
  assert.deepEqual(Object.values(catalog.defaults).map(id => catalog.records.get(id)?.name), [
    'Cache Machine', 'Cache Process', 'Cache Filament',
  ]);
  const process = [...catalog.records.values()].find(record => record.category === 'process');
  assert.equal(process?.value.before_layer_change_gcode, 'G92 E0');
});

test('An unconfigured vendor cache exposes all compatible profiles and its printer defaults', async t => {
  const { root, write } = fixture(t);
  const exe = write('bin/orca-slicer', '');
  const machineName = 'Fixture Printer 0.4 nozzle';
  const processName = '0.20mm Standard @Fixture Printer 0.4 nozzle';
  const derivedName = '0.28mm Draft @Fixture Printer 0.4';
  const filamentName = 'Fixture PLA @Fixture Printer 0.4 nozzle';
  const prefixed = value => {
    const bytes = Buffer.from(value), length = Buffer.alloc(8);
    length.writeBigUInt64LE(BigInt(bytes.length));
    return Buffer.concat([length, bytes]);
  };
  const entry = (category, name, body = Buffer.alloc(0)) => {
    const relative = `${category}/${name}.json`;
    const title = Buffer.from(name), pathBytes = Buffer.from(relative);
    return Buffer.concat([prefixed(name), prefixed(relative), body]);
  };
  const cache = Buffer.concat([
    Buffer.from('vendor'),
    entry('process', 'fdm_process_common'),
    entry('process', processName, prefixed(machineName)),
    entry('process', derivedName),
    entry('filament', filamentName, prefixed(machineName)),
    entry('machine', machineName, Buffer.concat([prefixed(filamentName), prefixed(processName)])),
  ]);
  const cacheFile = path.join(root, 'resources', 'profiles', 'Fixture.opc');
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, cache);
  const catalog = await profiles(exe, path.join(root, 'config'));
  assert.deepEqual(catalog.choices.machine.map(record => record.name), [machineName]);
  assert.deepEqual(catalog.choices.process.map(record => record.name), [processName, derivedName]);
  assert.deepEqual(catalog.choices.filament.map(record => record.name), [filamentName]);
  assert.deepEqual(Object.values(catalog.defaults).map(id => catalog.records.get(id)?.name),
    [machineName, processName, filamentName]);
  assert.deepEqual(catalog.choices.process[0].value.compatible_printers, [machineName]);
  assert.deepEqual(catalog.choices.process[1].value.compatible_printers, [machineName]);
  assert.equal(catalog.choices.process[0].value.before_layer_change_gcode, 'G92 E0');
  const visible = publicProfiles(catalog);
  assert.equal(visible.machine[0].group, 'Fixture');
  assert.deepEqual(visible.process[0].machines, [machineName]);
  const staged = await stageProfiles(catalog, catalog.defaults, path.join(root, 'stage'));
  for (const file of staged.paths) assert(fs.existsSync(file), file);
  assert.equal(fs.existsSync(path.join(root, 'stage/system/Fixture/process/fdm_process_common.json')), false);
});

test('Kobra 3 preserves four full-height exclusion strips in the isolated Orca profile', async t => {
  const { root, write } = fixture(t);
  const machineName = 'Anycubic Kobra 3 0.6 nozzle';
  const edges = [
    '0x0', '2.5x0', '2.5x255', '0x255', '0x255', '255x255', '255x252.5', '0x252.5',
    '255x255', '252.5x255', '252.5x0', '255x0', '0x0', '0x2.5', '255x2.5', '255x0',
  ];
  const executable = write('Orca/orca-slicer.exe', '');
  const source = write('Orca-Config/system/Anycubic/machine/Kobra.json', {
    type: 'machine', name: machineName, instantiation: 'true', bed_exclude_area: edges,
  });
  write('Orca-Config/OrcaSlicer.conf', JSON.stringify({ presets: { machine: machineName } }));
  const catalog = await profiles(executable, path.join(root, 'Orca-Config'));
  const staged = await stageProfiles(catalog, catalog.defaults, path.join(root, 'stage'));
  assert.equal(staged.migratedKobraBed, true);
  const converted = JSON.parse(fs.readFileSync(staged.paths[0]));
  assert.deepEqual(converted.bed_exclude_area, []);
  const areas = converted.bed_exclude_volumes.split('|').map(region => region.split(','));
  assert.equal(areas.length, 4);
  assert.deepEqual(areas.flat(), edges);
  assert.deepEqual(JSON.parse(fs.readFileSync(source)).bed_exclude_area, edges);
});

test('Linux release assets and version names are selected without a Windows download', { skip: process.platform !== 'linux' }, async () => {
  const release = { assets: [
    { name: 'OrcaSlicer_Windows_V2.5.3_x64_portable.zip' },
    { name: 'OrcaSlicer_Linux_AppImage_Ubuntu2404_aarch64_V2.5.3.AppImage' },
    { name: 'OrcaSlicer_Linux_AppImage_Ubuntu2404_V2.5.3.AppImage' },
  ] };
  assert.equal(releaseAsset(release, 'v2.5.3').name, process.arch === 'arm64'
    ? 'OrcaSlicer_Linux_AppImage_Ubuntu2404_aarch64_V2.5.3.AppImage'
    : 'OrcaSlicer_Linux_AppImage_Ubuntu2404_V2.5.3.AppImage');
  assert.equal(await systemVersion('/tmp/OrcaSlicer_Linux_AppImage_Ubuntu2404_V2.5.3.AppImage'), 'v2.5.3');
});

test('Linux portable installation extracts the AppImage and keeps its runtime layout', { skip: process.platform !== 'linux' }, async t => {
  const { root } = fixture(t);
  const script = '#!/bin/sh\n[ "$1" = "--appimage-extract" ] || exit 1\nmkdir -p squashfs-root/bin squashfs-root/resources/profiles\nprintf "#!/bin/sh\\n" > squashfs-root/AppRun\nchmod +x squashfs-root/AppRun\n: > squashfs-root/bin/orca-slicer\nexit 0\n';
  const bytes = Buffer.from(script);
  t.mock.method(global, 'fetch', async () => new Response(bytes));
  const { install } = require('../backend/orca-portable.cjs');
  const release = { version: 'v2.5.3', url: 'https://example.invalid/orca', size: bytes.length,
    digest: require('node:crypto').createHash('sha256').update(bytes).digest('hex') };
  const directory = await install(root, release, new AbortController().signal, () => {});
  for (const item of ['AppRun','bin/orca-slicer','resources/profiles']) assert(fs.existsSync(path.join(directory,item)), item);
});

test('Reads only real per-plate Orca statistics and rejects an empty or incomplete result', () => {
  const plate = n => strToU8(JSON.stringify({ generator: 'OrcaSlicer 2.5.1',
    summary: { time: 83, weight: 2, layer_count: n, filaments: [{ support: { weight: 0.2 } }] } }));
  const complete = zipSync({ 'Metadata/plate_2.statistics.json': plate(17), 'Metadata/plate_1.statistics.json': plate(20),
    'Metadata/project_settings.config': strToU8('ignored') });
  assert.deepEqual(readSliceStatistics(complete).map(p => [p.plate, p.layers, p.supportGrams]), [[1, 20, 0.2], [2, 17, 0.2]]);
  assert.throws(() => readSliceStatistics(zipSync({ model: strToU8('not sliced') })), { code: 'ORCA_STATISTICS' });
  assert.throws(() => readSliceStatistics(zipSync({ 'Metadata/plate_1.statistics.json': plate(0) })), { code: 'ORCA_STATISTICS' });
});

test('The authenticated Formnaro API advertises Orca on the registered profile and routes requests locally', async t => {
  const { root } = fixture(t);
  const seen = [];
  const service = { available: () => true, agentRequest: async (args, { rpc }) => {
    seen.push(args);
    return rpc('export', { format: '3mf', revision: args.revision });
  } };
  const unregister = registerOrcaSlicer(root, service, sliceSchema);
  const bridge = await startBridge({ directory: root, rpc: async (method, args) =>
    method === 'context' ? { requestSchema: {} } : { receipt: args } });
  t.after(async () => { unregister(); await bridge.close(); });
  const call = (route, body, authorized = true) => fetch(bridge.descriptor.url + '/v1/' + route, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(authorized ? { Authorization: 'Bearer ' + bridge.descriptor.token } : {}) },
    body: body && JSON.stringify(body),
  });
  assert.deepEqual((await (await call('context')).json()).orcaSlicerSchema, sliceSchema);
  const args = { action: 'slice', revision: '1234567890abcdef' };
  assert.equal((await call('orca', args, false)).status, 401);
  assert.deepEqual(await (await call('orca', args)).json(), { receipt: { format: '3mf', revision: args.revision } });
  assert.deepEqual(seen, [args]);
  unregister();
  assert.equal((await call('orca', args)).status, 404);
  assert.equal((await (await call('context')).json()).orcaSlicerSchema, undefined);
});

test('Orca MCP rejects arbitrary host actions and malformed print settings before model export', async () => {
  const service = createOrcaSlicer({ dataDirectory: path.join(os.tmpdir(), 'formnaro-orca-test-absent') });
  await assert.rejects(service.agentRequest({ action: 'openModel', path: 'unsafe' }), { code: 'ORCA_INPUT' });
  await assert.rejects(service.agentRequest({ action: 'slice', revision: 'stale', ids: [] }), { code: 'ORCA_INPUT' });
  await assert.rejects(service.agentRequest({ action: 'slice', revision: '1234567890abcdef', executable: 'unsafe' }), { code: 'ORCA_INPUT' });
});

test('Shared chat authenticates and can use another bridge operation while starting the agent', async t => {
  const { root } = fixture(t);
  let bridge;
  bridge = await startBridge({ directory: root, rpc: async (method, args) => {
    if (method === 'scene') return { revision: 'fedcba9876543210' };
    assert.equal(method, 'agent_chat');
    assert.deepEqual(args, { action: 'state' });
    const response = await fetch(bridge.descriptor.url + '/v1/scene', {
      headers: { Authorization: 'Bearer ' + bridge.descriptor.token },
      signal: AbortSignal.timeout(2500),
    });
    assert.equal(response.status, 200);
    return { scene: await response.json() };
  } });
  t.after(() => bridge.close());
  const submit = headers => fetch(bridge.descriptor.url + '/v1/agent-chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ action: 'state' }),
    signal: AbortSignal.timeout(4000),
  });
  assert.equal((await submit({})).status, 401);
  const authorized = { Authorization: 'Bearer ' + bridge.descriptor.token };
  assert.equal((await submit({ ...authorized, Origin: 'http://localhost' })).status, 403);
  const accepted = await submit(authorized);
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { scene: { revision: 'fedcba9876543210' } });
});

test('Each instance restores its own profile selection after a restart', async t => {
  const { root, write } = fixture(t);
  const exeName = process.platform === 'linux' ? 'AppRun' : 'orca-slicer.exe';
  const system = write('system/' + exeName, '');
  write('app/orca-slicer.json', { executable: system });
  const portableExe = write('portable/v2.5.1/' + exeName, '');
  if (process.platform === 'linux') { fs.chmodSync(system, 0o755); fs.chmodSync(portableExe, 0o755); }
  write('portable/version.json', { version: 'v2.5.1' });
  for (const [folder, name] of [['system/data_dir', 'System'], ['portable/data_dir', 'Portable']]) {
    write(folder + '/OrcaSlicer.conf', { presets: { machine: name },
      orca_presets: [{ machine: name, process: 'Process', filament: 'PLA' }] });
    for (const [category, preset] of [['machine', name], ['process', 'Process'], ['filament', 'PLA']])
      write(folder + '/user/default/' + category + '/preset.json', { name: preset, type: category });
  }
  const options = { dataDirectory: path.join(root, 'app'), portableRoot: path.join(root, 'portable'), writeAtomic: fs.writeFileSync };
  const service = createOrcaSlicer(options);
  for (const [mode, name] of [['system', 'System'], ['portable', 'Portable']]) {
    const state = await service.desktopRequest({ action: 'selectInstance', mode });
    assert.equal(state.choices.machine.find(p => p.id === state.defaults.machine).name, name);
    assert.equal(state.profileDir, path.join(root, mode, 'data_dir'));
    await service.desktopRequest({ action: 'configure', profiles: state.defaults });
    assert.throws(() => service.panelContact(mode === 'system' ? 'portable' : 'system'));
    service.panelContact(mode);
  }
  service.dispose();
  const next = createOrcaSlicer({ ...options, dialog: { showOpenDialog: async () => ({
    filePaths: [path.join(root, 'portable/v2.5.1/' + exeName)], canceled: false }) } });
  assert.equal((await next.agentRequest({ action: 'status' })).profiles.machine, 'Portable');
  await next.desktopRequest({ action: 'selectInstance', mode: 'system' });
  assert.equal((await next.agentRequest({ action: 'status' })).profiles.machine, 'System');
  const picked = await next.desktopRequest({ action: 'chooseExecutable' });
  assert.equal(picked.mode, 'portable');
  assert.equal(picked.profileDir, path.join(root, 'portable/data_dir'));
  next.dispose();
});

test('Failed portable update leaves the previous binary, profile and version available', async t => {
  const { root, write } = fixture(t);
  const { install, isNewer } = require('../backend/orca-portable.cjs');
  write('v2.5.1/orca-slicer.exe', 'prior executable');
  const config = write('data_dir/OrcaSlicer.conf', 'profile');
  const pointer = write('version.json', { version: 'v2.5.1' });
  t.mock.method(global, 'fetch', async () => new Response('bad'));
  await assert.rejects(install(root, { version: 'v2.5.2', url: 'https://example.invalid/', size: 3,
    digest: '0'.repeat(64) }, new AbortController().signal, () => {}), /Download/);
  assert.equal(fs.readFileSync(config, 'utf8'), 'profile');
  assert.equal(JSON.parse(fs.readFileSync(pointer)).version, 'v2.5.1');
  assert.deepEqual(fs.readdirSync(root).sort(), ['data_dir', 'v2.5.1', 'version.json']);
  assert.equal(isNewer('v2.9.10', 'v2.10.0'), false);
  assert.equal(isNewer('v2.10.0', 'v2.9.10'), true);
});

test('A verified portable update retains user data across versions', { skip: process.platform !== 'win32' }, async t => {
  const { root, write } = fixture(t);
  const { install } = require('../backend/orca-portable.cjs');
  const config = write('data_dir/OrcaSlicer.conf', 'user settings');
  write('v2.5.1/orca-slicer.exe', 'previous');
  const zip = zipSync({ 'orca/orca-slicer.exe': strToU8('new'), 'orca/OrcaSlicer.dll': strToU8('dll'),
    'orca/resources/profiles/vendor.opc': strToU8('vendor') });
  const release = { version: 'v2.5.2', url: 'https://example.invalid/', size: zip.length,
    digest: require('node:crypto').createHash('sha256').update(zip).digest('hex') };
  t.mock.method(global, 'fetch', async () => new Response(zip));
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(install(root, release, controller.signal, () => {}), { name: 'AbortError' });
  assert.equal(fs.existsSync(path.join(root, release.version)), false);
  const directory = await install(root, release, new AbortController().signal, () => {});
  assert.equal(fs.readFileSync(path.join(directory, 'orca-slicer.exe'), 'utf8'), 'new');
  assert.equal(fs.readFileSync(path.join(root, 'v2.5.1/orca-slicer.exe'), 'utf8'), 'previous');
  assert.equal(fs.readFileSync(config, 'utf8'), 'user settings');
});

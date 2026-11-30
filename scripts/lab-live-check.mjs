// Opt-in live check of the KI test lab against a real provider model.
// Runs every lab task class through the normal provider path and validates the
// returned command batch against the scene it was given. Never part of CI:
// requires a key from the environment and an explicit --yes.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { generate, testConnection } = require('../backend/ai-provider.cjs');
const { preset } = require('../backend/ai-provider-presets.cjs');
const { cases } = require('../backend/ai-diagnostic-cases.cjs');
const { assemblyCase } = require('../backend/ai-diagnostic-assembly.cjs');

const USAGE =
  'node scripts/lab-live-check.mjs --yes [--model deepseek-flash] [--efforts low,high,max]\n' +
  '  [--cases thread,drill] [--out work/lab-live] [--timeout 300000]\n' +
  'Environment: DEEPSEEK_API_KEY (required), DEEPSEEK_BASE_URL (optional).';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf('--' + name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
if (args.includes('--help') || !args.includes('--yes')) {
  console.log(USAGE);
  process.exit(args.includes('--help') ? 0 : 2);
}

const key = process.env.DEEPSEEK_API_KEY;
if (!key) {
  console.error('DEEPSEEK_API_KEY fehlt im Prozessumfeld.');
  process.exit(2);
}
const baseUrl = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
const model = option('model', 'deepseek-flash');
const efforts = option('efforts', 'low,high,max').split(',').filter(Boolean);
if (efforts.some((effort) => !['low', 'high', 'max'].includes(effort))) {
  console.error('Unbekannte Denkstufe. Erlaubt: low, high, max.');
  process.exit(2);
}
const config = { ...preset({ baseUrl }), baseUrl, model, authMode: 'api-key', protocol: 'chat' };
const timeoutMs = Number(option('timeout', '300000'));
const wanted = option('cases', '');
const allCases = [...cases, assemblyCase];
const selected = wanted ? allCases.filter((entry) => wanted.split(',').includes(entry.id)) : allCases;
if (!selected.length || selected.length !== (wanted ? wanted.split(',').filter(Boolean).length : allCases.length)) {
  console.error('Unbekannte Aufgabenauswahl: ' + wanted);
  process.exit(2);
}

// A lab fixture is a list of primitive creates; the app exposes them as scene
// objects with a root target, world bounds and a recipe. The check only needs
// the data the model may rely on for exact targets and dimensions.
function sceneFromFixture(entry) {
  const objects = entry.fixture.map((item, index) => {
    const size = item.size ?? [10, 10, 10];
    return {
      id: 'obj-' + (index + 1),
      name: item.name ?? item.type + ' ' + (index + 1),
      kind: 'cad',
      objectType: item.type,
      recipe: { type: item.type },
      solids: 1,
      hidden: false,
      locked: false,
      worldBounds: { size, center: item.pos ?? [0, 0, size[2] / 2] },
      target: { rootId: 'obj-' + (index + 1), path: [] },
    };
  });
  const selectedName = entry.selectName ?? (objects.length ? objects[0].name : undefined);
  const selected = objects.find((object) => object.name === selectedName) ?? objects[0];
  return {
    revision: 'live-' + entry.id + '-' + Date.now().toString(36),
    objects,
    selectionTargets: selected ? [selected.target] : [],
  };
}

const protectedNames = new Set(['Unbeteiligtes Teil']);
// Only references to existing scene roots matter. New objects created in the
// same batch carry their own `id`/alias and are not references.
function rootIds(value, found = new Set()) {
  if (!value || typeof value !== 'object') return found;
  if (Array.isArray(value)) {
    for (const item of value) rootIds(item, found);
    return found;
  }
  if (typeof value.rootId === 'string') found.add(value.rootId);
  for (const item of Object.values(value)) rootIds(item, found);
  return found;
}

// Lab criteria that do not need the CAD kernel: exact revision, real targets,
// no change to the protected part, a usable answer and reported usage.
function inspect(reply, scene) {
  const issues = [];
  const known = new Map(scene.objects.map((object) => [object.id, object]));
  const answer = reply.commands ?? reply.analysis ?? null;
  if (reply.revision !== scene.revision) issues.push('revision ' + reply.revision + ' != ' + scene.revision);
  if (!reply.commands && !reply.question && !reply.message) issues.push('keine Befehle, Rückfrage oder Antwort');
  if (Array.isArray(answer)) {
    if (!answer.length) issues.push('leere Befehlsliste');
    for (const id of rootIds(answer)) {
      const object = known.get(id);
      if (!object) issues.push('erfundene Kennung ' + id);
      else if (protectedNames.has(object.name)) issues.push('geschütztes Teil verändert: ' + object.name);
    }
  }
  const usage = reply.usage ?? {};
  if (!(usage.inputTokens > 0) || !(usage.outputTokens > 0)) issues.push('keine Nutzungsangaben');
  if (usage.model && usage.model !== model) issues.push('Modell ' + usage.model + ' != ' + model);
  return { issues, commands: Array.isArray(reply.commands) ? reply.commands.length : 0, question: Boolean(reply.question) };
}

const startedAt = new Date();
const report = {
  startedAt: startedAt.toISOString(),
  model,
  baseUrl,
  providerModels: [],
  efforts,
  runs: [],
  ok: false,
};

report.providerModels = (await testConnection(config, key)).models;

for (const entry of selected) {
  for (const effort of efforts) {
    const scene = sceneFromFixture(entry);
    const run = { case: entry.id, label: entry.label, effort, startedAt: new Date().toISOString() };
    const begin = Date.now();
    try {
      const reply = await generate(
        config,
        key,
        {
          prompt: entry.prompt,
          context: { instructions: 'Return one JSON command batch for the current revision.' },
          scene,
          labEffort: effort,
        },
        AbortSignal.timeout(timeoutMs),
      );
      const inspection = inspect(reply, scene);
      Object.assign(run, {
        ok: inspection.issues.length === 0,
        ms: Date.now() - begin,
        commands: inspection.commands,
        question: inspection.question,
        issues: inspection.issues,
        usage: {
          inputTokens: reply.usage?.inputTokens ?? null,
          outputTokens: reply.usage?.outputTokens ?? null,
          reasoningTokens: reply.usage?.reasoningTokens ?? null,
          costUSD: reply.usage?.estimatedCostUSD?.max ?? null,
        },
        reply: {
          label: reply.label ?? null,
          firstCommand: reply.commands?.[0] ?? null,
          question: reply.question ?? null,
          message: typeof reply.message === 'string' ? reply.message.slice(0, 400) : null,
        },
      });
    } catch (error) {
      Object.assign(run, {
        ok: false,
        ms: Date.now() - begin,
        issues: [String(error.code ?? '') + ' ' + String(error.message).replaceAll(key, '[redacted]')].filter(Boolean),
      });
    }
    report.runs.push(run);
    console.log(
      (run.ok ? 'OK   ' : 'FEHL ') + entry.id.padEnd(9) + effort.padEnd(5) +
        String(run.ms).padStart(6) + ' ms  ' + String(run.commands ?? '-').padStart(2) + ' Befehle  ' +
        (run.usage?.inputTokens ?? '-') + '/' + (run.usage?.outputTokens ?? '-') + ' Tokens' +
        (run.issues?.length ? '  ' + run.issues.join('; ') : ''),
    );
  }
}

report.finishedAt = new Date().toISOString();
report.ok = report.runs.length > 0 && report.runs.every((run) => run.ok);
report.totals = report.runs.reduce(
  (sum, run) => ({
    ms: sum.ms + (run.ms ?? 0),
    inputTokens: sum.inputTokens + (run.usage?.inputTokens ?? 0),
    outputTokens: sum.outputTokens + (run.usage?.outputTokens ?? 0),
    costUSD: sum.costUSD + (run.usage?.costUSD ?? 0),
  }),
  { ms: 0, inputTokens: 0, outputTokens: 0, costUSD: 0 },
);

const outRoot = path.resolve(option('out', 'work/lab-live'));
const directory = path.join(outRoot, startedAt.toISOString().replaceAll(':', '-').replace(/\..+$/, ''));
fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(path.join(directory, 'report.json'), JSON.stringify(report, null, 2));
console.log(
  '\n' + report.runs.filter((run) => run.ok).length + '/' + report.runs.length + ' Läufe bestanden, ' +
    report.totals.ms + ' ms, ' + report.totals.inputTokens + '/' + report.totals.outputTokens + ' Tokens, ' +
    report.totals.costUSD.toFixed(4) + ' USD.',
);
console.log('Bericht: ' + path.join(directory, 'report.json'));
process.exit(report.ok ? 0 : 1);

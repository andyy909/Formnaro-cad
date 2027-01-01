'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const modules = require('./ai-training-modules.cjs');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { Worker } = require('node:worker_threads');
const { writeTaskAtomicSync } = require('./ai-task-atomic.cjs');
const trainingSource = path.join(__dirname, '..', 'ai', 'training');
const pairs = require('../ai/training/pairs.json');
const cases = [
  ...require('../ai/training/core.json'),
  ...pairs.flatMap(([, a, x, b, y]) => [
    [a, x],
    [b, y],
  ]),
];
const normalize = (text) => text.toLowerCase().replace(/\s+/gu, ' ').trim();
const tests = new Set(cases.map(([text]) => normalize(text)));
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const write = (f, data) => writeTaskAtomicSync(f, JSON.stringify(data, null, 2));
const validId = (id) => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
function textField(value, max = 160) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f]|<\|/u.test(value))
    throw Error('Bitte kurzen Klartext eingeben.');
  return value.trim();
}
function ownRows(rows) {
  if (!Array.isArray(rows) || rows.length > 500) throw Error('Maximal 500 eigene Beispiele pro Durchgang.');
  const seen = new Set(tests);
  return rows.map(({ text, type, size }) => {
    const t = textField(text),
      key = normalize(t);
    if (seen.has(key)) throw Error('Der Satz ist doppelt oder für die Prüfung reserviert: ' + t);
    seen.add(key);
    if (type === 'skip') return [t, null];
    if (
      !['box', 'sphere', 'cylinder'].includes(type) ||
      !Array.isArray(size) ||
      size.length !== 3 ||
      !size.every((n) => Number.isSafeInteger(n) && n >= 1 && n <= 1000) ||
      (type !== 'box' && size[0] !== size[1]) ||
      (type === 'sphere' && size[0] !== size[2])
    )
      throw Error('Maße von 1 bis 1.000 mm verwenden. Durchmesser müssen übereinstimmen.');
    if (cases.some(([, c]) => c?.type === type && c.size.every((v, i) => size[i] === v)))
      throw Error('Dieser Zielkörper ist für die Prüfung reserviert. Bitte andere Maße wählen.');
    return [t, { op: 'create', type, size }];
  });
}
function score(rows) {
  const hit = rows.filter((r) => r.ok),
    bodies = rows.filter((r) => r.expected);
  return {
    total: rows.length,
    correct: hit.length,
    positive: bodies.length,
    created: hit.filter((r) => r.expected).length,
    skipped: hit.filter((r) => !r.expected).length,
    falseActions: rows.filter((r) => !r.expected && r.command).length,
    invalid: rows.filter((r) => !r.valid).length,
    pairs:
      rows.length === cases.length ? pairs.filter((_, i) => rows[48 + i * 2].ok && rows[49 + i * 2].ok).length : null,
  };
}
function readTrainingExamples(root) {
  const file = path.join(root, 'eigene.json');
  return fs.existsSync(file) ? read(file) : [];
}
function createTraining(root, home, source = trainingSource, portable = null) {
  const python = portable?.python ?? path.join(home, '.venv', 'Scripts', 'python.exe'),
    base = portable?.base ?? path.join(home, 'Qwen3-0.6B');
  const resident = require('./ai-resident.cjs').createResident(
    python,
    source,
    root,
    base,
    'auto',
    portable?.modules,
    portable?.cudaRoot,
  );
  fs.mkdirSync(root, { recursive: true });
  const records = new Map();
  // Virtual parents point into the installation. Only personal runs write profile files.
  if (portable) {
    const { core, active } = portable.stack;
    const bundled = (id) => ({
      id,
      bundled: true,
      stats: {},
      start: records.size,
      bytes: fs.statSync(path.join(portable.modules, id, 'adapter_model.safetensors')).size,
    });
    records.set(core, { ...bundled(core), name: 'Formnaro 14e · Grundkörper', mode: 'train', parent: 'base' });
    let previous = core;
    const enabled = {};
    for (const [add, id] of Object.entries(active).reverse()) {
      enabled[add] = id;
      records.set(id, {
        ...bundled(id),
        name: 'Formnaro 14e · DE/EN',
        mode: 'module',
        add,
        parent: previous,
        modules: { core, active: { ...enabled } },
      });
      previous = id;
    }
  }
  // The writer commits record.json last. An ID is immutable once published.
  // Read only new directories, never reload the selected model during discovery.
  function discover() {
    const pending = new Map();
    let skipped = 0;
    for (const id of fs.readdirSync(root)) {
      if (!validId(id) || records.has(id)) continue;
      const file = (name) => path.join(root, id, name);
      if (!fs.existsSync(file('record.json'))) continue;
      try {
        const r = read(file('record.json'));
        if (r.bundled) throw Error('Reservierter Modelltyp.');
        const required = ['after'];
        if (r.before) required.push('before');
        if (r.modules) required.push('extra-after', 'extra-before');
        if (r.adaptive) required.push('fresh-after', 'fresh-before');
        if (
          r.id !== id ||
          ![0, 1].includes(r.version) ||
          !Number.isFinite(r.start) ||
          !['train', 'module', 'test'].includes(r.mode) ||
          !r.after ||
          (r.mode === 'train' && !r.inheritModules && r.modules) ||
          (r.mode !== 'module' && r.add) ||
          required.some((name) => !Array.isArray(read(file(name + '.json'))))
        )
          throw Error('Unvollständiger Prüfstand.');
        if (r.mode !== 'test') {
          const weights = fs.statSync(file('adapter_model.safetensors'));
          if (
            !weights.isFile() ||
            !weights.size ||
            weights.size !== r.bytes ||
            read(file('adapter_config.json')).peft_type !== 'LORA' ||
            !read(file('stats.json')) ||
            !r.stats ||
            typeof r.name !== 'string'
          )
            throw Error('Unvollständiger Adapter.');
        }
        pending.set(id, r);
      } catch {
        skipped++;
      }
    }
    // A package can arrive in any directory order. Only admit children of
    // complete parents. Unresolved records will be retried on the next scan.
    let previous;
    do {
      previous = pending.size;
      for (const [id, r] of pending) {
        const bundle = r.mode === 'module' || r.inheritModules === true;
        if ((bundle || r.mode === 'test') && r.parent !== 'base' && !records.has(r.parent)) continue;
        pending.delete(id);
        records.set(id, r);
        try {
          if (bundle) {
            const stack = modules.assemble(id, records, (key) => records.has(key));
            if (r.modules?.core !== stack.core || !isDeepStrictEqual(r.modules?.active, stack.active))
              throw Error('Modulliste passt nicht zu den vorhandenen Gewichten.');
          }
        } catch {
          records.delete(id);
          skipped++;
        }
      }
    } while (pending.size && pending.size < previous);
    return skipped + pending.size;
  }
  discover();
  const drafts = path.join(root, 'eigene.json');
  let own = readTrainingExamples(root);
  let switching = false;
  let job = null,
    last = null;
  const baseBytes = fs.statSync(path.join(base, 'model.safetensors'), { throwIfNoEntry: false })?.size || 0;
  const state = () => ({
    baseBytes: portable
      ? fs.statSync(path.join(base, 'model.safetensors'), { throwIfNoEntry: false })?.size || 0
      : baseBytes,
    portable: !!portable,
    bundledCore: portable?.stack.core,
    bundledParent: portable?.parent,
    resident: resident.state(),
    current: job?.info || last,
    ready: fs.existsSync(python) && (portable ? portable.ready() : fs.existsSync(path.join(base, 'model.safetensors'))),
    records: [...records.values()].sort((a, b) => a.start - b.start),
  });
  function stop() {
    if (!job) return;
    job.info.stopping = true;
    job.cancelSurvey?.();
    if (job.info.mode === 'ask') resident.release();
    else {
      fs.writeFileSync(path.join(job.dir, 'stop'), '1');
      // Stop an isolated CPU run even during slow imports. Commit only after clean exit.
      if (portable) job.proc?.kill();
    }
  }
  let cached = null;
  function inferencePlan(parent) {
    if (
      cached?.parent === parent &&
      resident.state().parent === parent &&
      ['loading', 'ready'].includes(resident.state().phase)
    )
      return { ...cached };
    if (parent !== 'base' && (!validId(parent) || !['train', 'module'].includes(records.get(parent)?.mode)))
      throw Error('Modell nicht vorhanden.');
    const plan = { parent, mode: 'ask' };
    modules.planModules(plan, {}, records, root, validId);
    cached = plan;
    return { ...plan };
  }
  function release() {
    if (job?.info.mode === 'ask') {
      job.info.stopping = true;
      job.cancelSurvey?.();
    }
    cached = null;
    return resident.release();
  }
  function start(input) {
    if (job || switching) throw Error('Ein Lauf oder Modellwechsel ist bereits aktiv.');
    if (!state().ready) throw Error('Lokale Python-Umgebung oder Qwen3 fehlt.');
    const { mode, parent } = input;
    if (!['ask', 'test', 'module', 'train'].includes(mode)) throw Error('Unbekannter Lauf.');
    if (
      mode !== 'ask' &&
      parent !== 'base' &&
      (!validId(parent) ||
        !['train', 'module'].includes(records.get(parent)?.mode) ||
        (!records.get(parent).bundled && !fs.existsSync(path.join(root, parent, 'adapter_model.safetensors'))))
    )
      throw Error('Modell nicht vorhanden.');
    const id = crypto.randomUUID(),
      dir = path.join(root, id);
    const plan =
      mode === 'ask'
        ? inferencePlan(parent)
        : { parent, mode, seed: crypto.randomInt(1000000000), batch: portable ? 1 : 8 };
    if (mode !== 'ask') modules.planModules(plan, input, records, root, validId);
    if (mode === 'train') {
      if (
        !(portable ? [4, 400, 1600, 4800, 10000] : [400, 1600, 4800, 10000]).includes(input.count) ||
        ![1, 2, 3].includes(input.epochs) ||
        ![0, 1, 4, 12].includes(input.repeat)
      )
        throw Error('Ungültiger Trainingsumfang.');
      Object.assign(plan, {
        name: textField(input.name, 60),
        quick: input.count === 4,
        adaptive: input.count !== 4,
        count: input.count,
        epochs: input.epochs,
        own: input.repeat ? ownRows(own) : [],
        repeat: input.repeat,
      });
    }
    let surveyJob;
    if (mode === 'ask') {
      plan.text = textField(input.text);
      if (input.survey) {
        if (!plan.stack?.active.survey || input.reply || input.workshop) throw Error('Keine Bauteilprüfung verfügbar.');
        const { bytes, sample, locked } = input.survey;
        const datum = input.survey.datum === true;
        if (datum && !plan.stack.active.datum) throw Error('Kein Modul für Plattenbezüge verfügbar.');
        const samples = datum ? require('../ai/training/datum.json') : require('../ai/training/survey.json');
        const demo = Number.isInteger(sample) && samples[sample];
        if (bytes != null ? !(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 2 * 1024 * 1024 : !demo)
          throw Error('Bitte ein Muster oder eine STEP-Datei bis 2 MiB auswählen.');
        surveyJob = { datum, text: plan.text, locked: locked === true, ...(bytes ? { bytes } : { demo }) };
      }
      if (input.workshop) {
        if (
          !plan.stack?.active.workshop ||
          input.reply ||
          typeof input.workshop !== 'string' ||
          !Object.hasOwn(require('../ai/training/workshop.json').scenes, input.workshop)
        )
          throw Error('Ungültige Übungsszene.');
        plan.workshop = input.workshop;
        if (input.wallPair != null) plan.wallPair = input.wallPair;
      }
      if (input.reply === true) {
        const english = input.language === 'en';
        if (!plan.stack?.active[english ? 'replyEn' : 'reply']) throw Error('Kein Antwortmodul vorhanden.');
        if (english) plan.language = 'en';
        plan.reply = true;
      }
    }
    if (mode !== 'ask') {
      fs.mkdirSync(dir);
      write(path.join(dir, 'plan.json'), plan);
    }
    const info = {
      id,
      parent,
      mode,
      name: plan.name,
      start: Date.now(),
      phase: 'load',
      running: true,
      checks: plan.stack ? modules.total(plan, cases.length) : mode === 'train' ? (plan.quick ? 4 : 112) : 80,
      size: (plan.count + own.length * plan.repeat) * plan.epochs || 0,
      epochs: plan.epochs,
      curve: [],
      event: {},
    };
    job = { dir, info };
    function finish(error) {
      if (job?.info !== info) return;
      info.running = false;
      info.end = Date.now();
      info.phase = info.stopping ? 'stopped' : error ? 'error' : 'done';
      if (error && !info.stopping) info.error = String(error.message || error).slice(-600);
      last = info;
      job = null;
      // Only the run directory just created here, never a parent checkpoint.
      if (info.phase !== 'done' && mode !== 'ask') {
        if (validId(id) && path.dirname(dir) === root) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      }
    }
    function commit(geometry) {
      if (info.stopping) return finish();
      const after = read(path.join(dir, 'after.json'));
      const record = {
        id,
        parent,
        mode,
        start: info.start,
        end: Date.now(),
        name: plan.name,
        stats: info.stats,
        own: plan.own?.length,
        repeat: plan.repeat,
        seed: plan.seed,
        generated: plan.count,
        after: score(after),
        add: plan.add,
        replace: plan.replace,
        modules: plan.stack ? modules.summary(plan, id, (n) => read(path.join(dir, n + '.json')), score) : null,
        adaptive: plan.adaptive
          ? {
              ...read(path.join(dir, 'adaptive.json')),
              before: score(read(path.join(dir, 'fresh-before.json'))),
              after: score(read(path.join(dir, 'fresh-after.json'))),
            }
          : null,
        before: mode === 'train' || plan.stack ? score(read(path.join(dir, 'before.json'))) : null,
        geometry,
        version: 1,
        bytes:
          mode === 'train' || mode === 'module' ? fs.statSync(path.join(dir, 'adapter_model.safetensors')).size : 0,
      };
      write(path.join(dir, 'record.json'), record);
      records.set(id, record);
      finish();
    }
    function update(ev) {
      if (ev.phase) info.phase = ev.phase;
      if (['transfer', 'language', 'clarify', 'dialog', 'reply'].includes(ev.phase)) info.event = ev;
      if (ev.phase === 'device') {
        info.gpu = ev.gpu;
        info.batch = ev.batch;
        plan.batch = ev.batch;
        write(path.join(dir, 'plan.json'), plan);
      }
      if (ev.phase === 'loaded') info.gpu = ev.gpu;
      if (ev.phase === 'answer') {
        info.answer = ev.answer;
        if (plan.workshop && ev.exercise) info.exercise = ev.exercise;
        if (plan.reply && ev.reply === true) info.reply = true;
        if (mode === 'ask' && ev.questionField && !ev.tap && ev.sourceText === plan.text) {
          info.followUp = { field: ev.questionField, text: plan.text };
          if (ev.language === 'en') info.followUp.language = 'en';
          if (plan.stack?.active.dialog && Array.isArray(ev.questions)) info.followUp.questions = ev.questions;
        }
        if (mode === 'ask' && ev.tap) info.tap = ev.tap;
        if (mode === 'ask' && ev.sleeve) info.sleeve = ev.sleeve;
      }
      if (ev.phase === 'before' || ev.phase === 'after' || ev.phase === 'train' || ev.phase === 'encode') {
        info.event = ev;
        if (ev.phase === 'train') {
          info.trained = ev.done;
          info.curve.push(ev.loss);
        }
        if (ev.phase === 'before') {
          info.pre = ev.done;
          info.preSeconds = ev.seconds;
          info.preHits = ev.correct;
        }
        if (ev.phase === 'after') {
          info.post = ev.done;
          info.postHits = ev.correct;
        }
      }
      if (ev.stats) info.stats = ev.stats;
    }
    function complete() {
      if (job?.info !== info) return;
      if (info.stopping) return finish();
      if (mode === 'ask' && !info.tap && !info.sleeve && !info.exercise) return finish();
      info.phase = 'geometry';
      try {
        const w = new Worker(
          path.join(
            source,
            info.exercise ? 'workshop-worker.mjs' : info.tap || info.sleeve ? 'tap-preview.mjs' : 'geometry.mjs',
          ),
          {
            workerData: info.exercise || info.tap || info.sleeve || dir,
          },
        );
        let result = null;
        w.on('message', (v) => {
          if (v.progress) info.cad = v.progress;
          else result = v;
        });
        w.on('error', finish);
        w.on('exit', (code) => {
          if (job?.info !== info) return;
          try {
            if (code || !result) throw Error('Die CAD-Prüfung ist nicht vollständig.');
            if (info.exercise) {
              info.answer += '\n' + result.kind + ' · ' + result.message;
              if (result.wallPair) info.wallPair = result.wallPair;
              return finish();
            }
            if (info.sleeve) {
              info.answer +=
                '\n' +
                (result.valid
                  ? 'CAD bestätigt · Hülse Ø' +
                    result.outer +
                    '/' +
                    result.inner +
                    ' × ' +
                    result.length +
                    ' mm · Wand ' +
                    result.wall +
                    ' mm · durchgehend · ' +
                    result.volume.toFixed(2) +
                    ' mm³'
                  : 'CAD-Prüfung fehlgeschlagen · ' + result.error);
              return finish();
            }
            if (info.tap) {
              info.answer +=
                '\n' +
                (result.valid
                  ? 'CAD bestätigt · ' +
                    (info.tap.op === 'tap'
                      ? (info.tap.target === 'plate' ? 'Platte' : 'Block') + ' · mittig von oben'
                      : 'Prüfplatte · X' +
                        result.x +
                        ' Y' +
                        result.y +
                        (result.coreDiameter ? ' · Kernloch Ø' + result.coreDiameter + ' mm' : '')) +
                    ' · ' +
                    (result.through
                      ? 'durchgehend'
                      : result.depth + ' mm tief · Restboden ' + result.remaining + ' mm') +
                    (info.tap.op === 'bore' ? ' · Bohrungsachse geprüft' : ' · Profil und Drehrichtung geprüft') +
                    ' · weitere Bohrungen erhalten.'
                  : 'CAD-Prüfung fehlgeschlagen · ' + result.error);
              return finish();
            }
            commit(result);
          } catch (e) {
            finish(e);
          }
        });
      } catch (e) {
        finish(e);
      }
    }
    if (surveyJob) {
      // Only a question and then measured features reach the model. The CAD
      // worker has no access to the open document, the file path or model IDs.
      info.phase = 'geometry';
      try {
        const w = new Worker(path.join(source, 'survey-worker.mjs'), { workerData: surveyJob });
        job.cancelSurvey = () => {
          void w.terminate();
        };
        let result;
        w.on('message', async (msg) => {
          if (job?.info !== info || info.stopping) return;
          if (!msg.prompt) {
            result = msg;
            return;
          }
          try {
            info.phase = 'ask';
            const ev = await resident.request({ ...plan, survey: true, datum: surveyJob.datum, text: msg.prompt });
            if (job?.info !== info || info.stopping) return;
            info.phase = 'geometry';
            w.postMessage({ raw: ev.answer });
          } catch (e) {
            w.postMessage({ error: e.message });
          }
        });
        w.on('error', finish);
        w.on('exit', (code) => {
          if (job?.info !== info) return;
          if (info.stopping) return finish();
          if (code || !result?.answer) return finish(Error('Bauteilprüfung unvollständig.'));
          info.answer = result.answer;
          info.drawing = result.drawing;
          finish();
        });
      } catch (e) {
        finish(e);
      }
    } else if (mode === 'ask') {
      resident
        .request(plan)
        .then((answer) => {
          if (job?.info !== info) return;
          update(answer);
          complete();
        })
        .catch(finish);
    } else {
      resident
        .release()
        .then(() => {
          if (info.stopping) return finish();
          function launch(device) {
            let stderr = '';
            const proc = spawn(python, ['-I', '-B', '-u', path.join(source, 'runner.py'), dir, base], {
              windowsHide: true,
              env: {
                ...process.env,
                FORMNARO_AI_MODULES: portable?.modules || '',
                FORMNARO_AI_DEVICE: device,
                FORMNARO_AI_CUDA_ROOT: device === 'auto' ? portable?.cudaRoot?.() || '' : '',
              },
              cwd: source,
              stdio: ['ignore', 'pipe', 'pipe'],
            });
            job.proc = proc;
            proc.stderr.on('data', (b) => {
              stderr = (stderr + b.toString()).slice(-1800);
            });
            createInterface({ input: proc.stdout }).on('line', (line) => {
              let ev;
              try {
                ev = JSON.parse(line);
              } catch {
                return;
              }
              update(ev);
            });
            proc.once('error', finish);
            proc.once('close', (code) => {
              if (code === 78 && device === 'auto' && job?.info === info && !info.stopping) {
                Object.assign(info, {
                  phase: 'load',
                  gpu: 'CPU',
                  fallback: true,
                  curve: [],
                  event: {},
                  stats: null,
                  pre: 0,
                  post: 0,
                  trained: 0,
                });
                return launch('cpu');
              }
              if (code !== 0) return finish(Error(stderr || 'Python beendet mit Code ' + code));
              complete();
            });
          }
          launch('auto');
        })
        .catch(finish);
    }
    return state();
  }
  function api(input) {
    switch (input?.action) {
      case 'activate': {
        if (job || switching || resident.state().phase === 'loading')
          throw Error('Bitte den laufenden Vorgang abwarten.');
        if (!state().ready) throw Error('Lokale Python-Umgebung oder Qwen3 fehlt.');
        const plan = inferencePlan(input.parent);
        switching = true;
        return resident
          .request(plan)
          .then(() => {
            const info = resident.state();
            if (info.phase !== 'ready' || info.parent !== plan.parent) throw Error('Modellwechsel unterbrochen.');
            return info;
          })
          .finally(() => {
            switching = false;
          });
      }
      case 'prepare': {
        if (job || switching) return state();
        if (!state().ready) throw Error('Lokale Python-Umgebung oder Qwen3 fehlt.');
        const plan = inferencePlan(input.parent);
        if (resident.state().parent !== plan.parent || !['loading', 'ready'].includes(resident.state().phase)) {
          resident.request(plan).catch(() => {}); // asynchronous errors surface in state()
        }
        return state();
      }
      case 'release':
        release();
        return state();
      case 'state':
        return state();
      case 'scan': {
        if (job || switching) return { busy: true };
        const skipped = discover();
        return { skipped, records: input.known === records.size ? null : state().records };
      }
      case 'examples':
        return own;
      case 'save': {
        if (job) throw Error('Bitte erst den laufenden Versuch beenden.');
        ownRows(input.rows);
        own = input.rows.map(({ text, type, size }) => ({
          text: text.trim(),
          type,
          ...(type === 'skip' ? {} : { size }),
        }));
        write(drafts, own);
        return own;
      }
      case 'details': {
        const id = input.id;
        if (!validId(id) || !records.has(id) || records.get(id).bundled) throw Error('Lauf nicht gefunden.');
        const get = (file) => read(path.join(root, id, file + '.json'));
        const result = {
          survey: fs.existsSync(path.join(root, id, 'survey-score.json')) ? get('survey-score') : null,
          workshop: fs.existsSync(path.join(root, id, 'workshop-score.json')) ? get('workshop-score') : null,
          english: fs.existsSync(path.join(root, id, 'english-dialog.json')) ? get('english-dialog') : null,
          reply: fs.existsSync(path.join(root, id, 'reply.json')) ? get('reply') : null,
          dialog: fs.existsSync(path.join(root, id, 'dialog.json')) ? get('dialog') : null,
          clarification: fs.existsSync(path.join(root, id, 'clarification.json')) ? get('clarification') : null,
          language: fs.existsSync(path.join(root, id, 'xy-language.json')) ? get('xy-language') : null,
          transfer: fs.existsSync(path.join(root, id, 'transfer.json')) ? get('transfer') : null,
          rows: get('after'),
          extra: records.get(id).modules ? get('extra-after') : [],
          extraBefore: records.get(id).modules ? get('extra-before') : [],
          fresh: records.get(id).adaptive ? get('fresh-after') : [],
          freshBefore: records.get(id).adaptive ? get('fresh-before') : [],
          before: records.get(id).before ? get('before') : [],
          loss: ['train', 'module'].includes(records.get(id).mode) ? get('stats').loss : [],
        };
        if (result.reply && records.get(id).add === 'reply' && records.get(id).replace) {
          const prev = records.get(records.get(id).parent)?.modules?.active?.reply;
          if (validId(prev) && records.has(prev) && fs.existsSync(path.join(root, prev, 'reply.json'))) {
            const baseline = read(path.join(root, prev, 'reply.json'));
            if (
              Array.isArray(baseline) &&
              baseline.length === result.reply.length &&
              baseline.every(
                (v, i) =>
                  v.text === result.reply[i].text &&
                  JSON.stringify(v.expected) === JSON.stringify(result.reply[i].expected),
              )
            )
              result.previousReply = baseline;
          }
        }
        result.review = modules.reviewRun(root, records, id, validId, result);
        result.focus = fs.existsSync(path.join(root, id, 'tap-focus.json')) ? get('tap-focus') : null;
        return result;
      }
      case 'start':
        return start(input);
      case 'stop':
        stop();
        return state();
      default:
        throw Error('Unbekannte Trainingsaktion.');
    }
  }
  function variant(id) {
    const record = records.get(id);
    if (!record || record.bundled || record.mode === 'test') throw Error('Unbekannte Modellversion.');
    return inferencePlan(id).stack ?? { core: id, active: {} };
  }
  return { api, stop, release, variant };
}
function installTraining(win, root, home, source) {
  const { ipcMain, shell } = require('electron');
  const lab = createTraining(root, home, source);
  ipcMain.handle('cad-ai:training', async (event, input) => {
    try {
      if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
        throw Error('Ungültiges Laborfenster.');
      if (input?.action === 'folder') {
        const error = await shell.openPath(root);
        if (error) throw Error(error);
        return { ok: true, value: true };
      }
      return { ok: true, value: await lab.api(input) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  require('./app-window.cjs').onWindowClosed(win, () => {
    lab.stop();
    lab.release();
    ipcMain.removeHandler('cad-ai:training');
  });
}
module.exports = { installTraining, createTraining, readTrainingExamples, ownRows, score, cases };

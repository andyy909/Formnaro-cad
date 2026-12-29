import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { studioPlan } from '../src/cad-lab-studio.js';
import { compactLadders, compactLimits } from '../src/cad-lab-compact-plan.js';
import { runSimpleBenchmark } from '../src/cad-lab-simple-run.js';
import { createSupplementalEvidence } from '../backend/ai-lab-supplemental-evidence.cjs';
import { benchmarkRunsFromReports, benchmarkPlans } from '../ai/lab-benchmark-overview.mjs';
import { assessment } from '../src/cad-lab-assessment.js';

const tasks = ladders => [...ladders.values()].flatMap(d => d.tasks);
test('Schnelltest v13 und reproduzierbare Prüfpläne', async () => {
  const snapshot = structuredClone(compactLadders);
  assert.deepEqual(compactLimits, { minutes: 18, requests: 35, attempts: 1, version: 13, photos: false });
  assert.equal(tasks(snapshot).length, 25);
  for (const [mode, count] of Object.entries({ standard:15, motionArm:2, motionMatch:12, motionFinal:3, diagnosis:6, catalogue:88, constructorTest:40, adaptive:88 })) {
    const plan = await studioPlan(mode);
    const entries = tasks(plan.ladders);
    assert.equal(entries.length, count);
    assert.equal(new Set(entries.map(t => t.id)).size, count);
    assert.ok(entries.every(t => t.seconds > 0 && t.requests > 0 && t.label));
    assert.deepEqual(plan, await studioPlan(mode));
  }
  assert.notDeepEqual(await studioPlan('standard'), await studioPlan('standard', { seed: 2 }));
  await assert.rejects(studioPlan('standard', { seed: -1 }));
  assert.deepEqual(snapshot, compactLadders);
});

async function run(kind, studioOptions, trial, store) {
  const reports = new Map();
  const run = await runSimpleBenchmark({
    kind, studioOptions, modeler: { model: 'offline', providerId: 'test' }, model: { vision: true },
    signal: new AbortController().signal,
    desktop: { developmentEvidence({ report }) {
      reports.set(report.id, structuredClone(report));
      return store?.save(report) ?? { path: '' };
    } },
    render() {}, status() {}, showSummary() {},
    makeRuntime: async ({ signal }) => ({
      connection: { model: 'offline' }, signal,
      generate: async ({ prompt, benchmarkModelRequests }) => {
        assert.ok(benchmarkModelRequests <= 63);
        return ({ ...(prompt.startsWith('Diagnose') ? { message: 'Kurven fehlen' } : prompt==='Wegpunkte' ? {commands:[]} : { question: 'Kurven?' }),
        usage: { benchmarkModelRequests: 1, inputTokens: 100, outputTokens: 4 } });
      },
    }), trial,
  });
  assert.deepEqual(run.domains.filter(d => d.status === 'error').map(d=>d.reason), []);
  return { run, reports: [...reports.values()] };
}
const result = passed => ({ checks: [{ label: 'Maß', passed }] });

test('Drei unabhängige Versuche, getrennte Varianten und vollständiges ZIP', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'formnaro-labor-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const store = createSupplementalEvidence(directory);
  let count = 0;
  const { run: summary, reports } = await run('catalogue', { attempts: 3 }, async () => result(++count % 3 === 2), store);
  assert.equal(count, 264);
  assert.equal(summary.solvedStages, 88);
  assert.equal(summary.domains[0].stages[0].metrics.first, 'failed');
  assert.equal(reports[0].metrics.mean, 33);
  const zip = unzipSync(store.exportData(reports.at(-1).id).data);
  const exported = JSON.parse(strFromU8(zip['Ergebnis.json']));
  assert.equal(exported.attemptsByStage.length, 88);
  assert.equal(exported.reportCount, 88);
  assert.equal(exported.summary.plan.attempts, 3);
  const other = await run('catalogue', { attempts: 3, seed: 2 }, async () => result(true));
  const runs = benchmarkRunsFromReports([...reports,...other.reports]);
  assert.equal(benchmarkPlans(runs).length, 2);
  assert.equal(runs[0].tasks.length, 88);
  const { benchmarkOverview } = await import('../ai/lab-benchmark-overview.mjs');
  const { renderBenchmarkOverview } = await import('../src/cad-ai-lab-benchmark-overview.js');
  const container = {};
  renderBenchmarkOverview(container, benchmarkOverview([runs.find(r => r.runId === summary.id)]));
  assert.match(container.innerHTML, /88\/264/);
  assert.match(container.innerHTML, /0\/88/);
});

test('Grenztest stoppt nur den betroffenen Bereich, technische Fehler bleiben offen', async () => {
  let first = true;
  const { run: summary, reports } = await run('adaptive', {}, async () => {
    if (first) { first = false; throw Error('terminated'); }
    return result(false);
  });
  assert.equal(reports.length, 16);
  assert.equal(summary.failedStages, 15);
  assert.equal(reports[0].outcome, 'open');
  assert.equal(reports[0].metrics.mean, null);
  assert.equal(summary.domains[0].stages[2].cause, 'frontier');
});

test('Diagnose trennt die Selbstauskunft vom Ergebnis und zählt alle Aufrufe', async () => {
  const { run: summary, reports } = await run('diagnosis', {}, async (domain,task,rt) => {
    await rt.generate({ prompt: 'Detail', context: {}, scene: { revision: '1' } });
    return result(false);
  });
  assert.equal(summary.providerRequests, 12);
  assert.equal(summary.openStages, 6);
  assert.equal(reports[0].metrics.diagnosis, 'Kurven fehlen');
  assert.equal(reports[0].cause, 'question');
  assert.equal(reports[0].results[0].requestEvidence[1].diagnostic, true);
  assert.equal(assessment({ status:'passed', requestEvidence:[{correction:'retry'}] }).corrected,true);
});

test('Werkzeugdiagnose sendet nur die explizit angeforderte Ansicht', async () => {
  const { runDomainTrial } = await import('../src/cad-lab-frontiers.js');
  const { loadCadKernel } = await import('../src/cad-kernel-loader.js');
  const { createCadController } = await import('../src/cad-controller.js');
  const { createCadWorkerRuntime } = await import('../src/cad-worker-runtime.js');
  const kernel = await loadCadKernel({ print() {}, printErr() {} });
  const plan = await studioPlan('diagnosis');
  for (const task of tasks(plan.ladders).filter(t => t.drawingStage === 2)) {
    const scenes = [];
    await runDomainTrial('Werkzeugdiagnose', task, {
      signal: new AbortController().signal,
      createController: () => createCadController({ createWorker() {
        const worker = {};
        const runtime = createCadWorkerRuntime({createKernel: async () => kernel,
          postMessage: data => queueMicrotask(() => worker.onmessage?.({data}))});
        worker.postMessage = data => runtime.receive(structuredClone(data));
        worker.terminate = () => runtime.dispose();
        return worker;
      } }),
      generate: async args => { scenes.push(args.scene); return {question:'curves 1'}; },
    });
    assert.ok(scenes[0].drawings.length);
    assert.equal(scenes[0].projectionCurves, undefined);
    assert.ok(!JSON.stringify(scenes[0]).includes('"curves":'));
    assert.equal(scenes.length, task.curves ? 2 : 1);
    if (task.curves) {
      assert.equal(scenes[1].projectionCurves.length, 1);
      const [view] = scenes[1].projectionCurves;
      assert.equal(view.curves.length, scenes[0].curveAccess.views[0].count);
      assert.equal(view.viewId, scenes[0].curveAccess.views[0].viewId);
    }
  }
});

test('Gesamtbudget über 63 wird je Modellanfrage begrenzt, Diagnosen erlauben Text', async () => {
  const { askForBlocker } = await import('../src/cad-lab-assessment.js');
  const row = { requestEvidence: [{ reply: {question:'Kurven?'} }] };
  const scene = { revision: 'r', projectionCurves: [{ sheetId: 's' }] };
  await askForBlocker(async args => ({message:args.chat && !args.scene.projectionCurves ? 'ok' : 'error'}), {prompt:'Detail', scene}, row);
  assert.equal(scene.projectionCurves.length, 1);
  assert.equal(row.diagnosis, 'ok');
  const { run: summary } = await run('constructorTest', {}, async (_d,_t,rt) => {
    await rt.generate({prompt:'Test',context:{},scene:{revision:'a'}});
    return result(true);
  });
  assert.equal(summary.providerRequests,40);
  assert.equal(summary.solvedStages,40);
});

test('Kurvenabruf bleibt auf gelistete Ansichten beschränkt und kostet keine Selbstständigkeit', async () => {
  const { generateDrawing } = await import('../src/cad-lab-drawing.js');
  const sheets = [{ id:'s', annotations:[], views:[1, 2, 3].map(id => ({ id, projection:{ curves:[id] } })) }];
  for (const question of ['curves 1 3','curves 0','curves 4','curves 1 2 3','curves *','Kurven?']) {
    const scenes = [], records = [];
    await generateDrawing({ signal:new AbortController().signal, curveAccess:true,
      generate: async ({ scene }) => { scenes.push(scene); return {question}; },
      benchmark: { recordCurveRequest: views => records.push(views) },
    }, {scene: {objects:[], revision:'r'}}, sheets);
    if (question === 'curves 1 3') {
      assert.deepEqual(scenes[1].projectionCurves.map(v => v.curves), [[1],[3]]);
      assert.equal(records.length, 1);
      assert.equal(scenes.length, 2);
    } else assert.equal(scenes.length, 1);
  }
  const score = assessment({ status:'passed', requestEvidence:[
    {responseKind:'curve-request', reply:{question:'curves 1'}}, {reply:{commands:[]}},
  ] });
  assert.equal(score.score, 100);
});

test('Modellvergleich · alle Stufen trotz Fehler, offene Versuche und getrennte Pläne',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'formnaro-motion-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const store=createSupplementalEvidence(directory);
  let count=0;
  const a=await run('motionMatch',{attempts:3},async()=>{
    count++;
    if (count===2) throw Error('Transport');
    return result(count%3===0);
  },store);
  assert.equal(count,36);
  assert.equal(a.run.solvedStages,12);
  assert.equal(a.run.domains.length,4);
  const zip=unzipSync(store.exportData(a.reports.at(-1).id).data);
  assert.equal(JSON.parse(strFromU8(zip['Ergebnis.json'])).reportCount,12);
  const b=await run('motionMatch',{attempts:1},async()=>result(false));
  const c=await run('motionMatch',{attempts:3,seed:2},async()=>result(false));
  const runs=benchmarkRunsFromReports([...a.reports,...b.reports,...c.reports]);
  assert.equal(benchmarkPlans(runs).length,3);
  const {benchmarkOverview}=await import('../ai/lab-benchmark-overview.mjs');
  const {renderBenchmarkOverview}=await import('../src/cad-ai-lab-benchmark-overview.js');
  const container={};
  const overview=benchmarkOverview(runs.filter(r=>r.runId===a.run.id));
  assert.deepEqual(overview.domains.map(d=>d.tasks),[3,3,3,3]);
  renderBenchmarkOverview(container,overview);
  assert.match(container.innerHTML,/3 \/ 8 · 1 offen/);
  assert.match(container.innerHTML,/3 \/ 9/);
});

test('Finale · getrennte Wertung und Diagnose bei fachlichen Fehlern',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'formnaro-final-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const store=createSupplementalEvidence(directory);
  const a=await run('motionFinal',{},async(_d,_t,rt)=>{
    await rt.generate({prompt:'Wegpunkte',context:{},scene:{revision:'a'}});
    return result(false);
  },store);
  assert.equal(a.run.failedStages,3);
  assert.equal(a.run.providerRequests,6);
  assert.ok(a.reports.every(r=>r.results[0].requestEvidence.at(-1).diagnostic));
  const zip=unzipSync(store.exportData(a.reports.at(-1).id).data);
  assert.equal(JSON.parse(strFromU8(zip['Ergebnis.json'])).reportCount,3);
  const [record]=benchmarkRunsFromReports(a.reports);
  assert.equal(record.kind,'motionFinal');
  assert.equal(record.tasks.length,3);
});

test('Bewegungsprüfungen trennen die Planung bei sonst gleichen Aufgaben',async()=>{
  for (const kind of ['motionMatch','motionFinal']) {
    const a=await studioPlan(kind,{pathMode:'auto',seed:2});
    const m=await studioPlan(kind,{pathMode:'manual',seed:2});
    const strip=plan=>tasks(plan.ladders).map(t=>{
      assert.equal(t.pathMode,plan.limits.pathMode);
      const copy={...t};
      delete copy.pathMode;
      return copy;
    });
    assert.deepEqual(strip(a),strip(m));
    assert.notEqual(a.limits.label,m.limits.label);
    assert.equal(a.limits.version,25);
    await assert.rejects(studioPlan(kind,{pathMode:'other'}));
    const reports=[];
    for(const mode of ['manual','auto']) {
      const entry=await run(kind,{pathMode:mode},async()=>result(true));
      reports.push(...entry.reports);
    }
    assert.equal(benchmarkPlans(benchmarkRunsFromReports(reports)).length,2);
  }
});

test('Arm 3D · zwei Aufgaben und maximal vier Anbieteraufrufe je Modus',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'formnaro-arm-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=createSupplementalEvidence(dir);
  const reports=[];
  for(const pathMode of ['manual','auto']){
    const entry=await run('motionArm',{pathMode},async(_d,task,rt)=>{
      assert.equal(task.pathMode,pathMode);
      for(let i=0;i<2;i++)await rt.generate({prompt:'Wegpunkte',context:{},scene:{revision:'a'}});
      return result(true);
    },store);
    assert.equal(entry.run.plan.maxModelRequests,4);
    assert.equal(entry.run.providerRequests,4);
    assert.equal(entry.run.solvedStages,2);
    assert.equal(entry.run.plan.version,26);
    assert.equal(entry.run.status,'finished');
    const zip=unzipSync(store.exportData(entry.reports.at(-1).id).data);
    assert.equal(JSON.parse(strFromU8(zip['Ergebnis.json'])).reportCount,2);
    reports.push(...entry.reports);
  }
  assert.equal(benchmarkPlans(benchmarkRunsFromReports(reports)).length,2);
});

test('KI-Labor · alle zehn R6-Stufen einzeln und die drei Vergleichspaare sind erreichbar',async()=>{
  const { r6Selections, motionPlanLabel } = await import('../src/cad-lab-studio.js');
  const seen = new Set();
  for(const [kind, choices] of Object.entries(r6Selections)){
    for(const [area, label] of choices){
      const single = /^\d+ ·/.test(label);
      for(const pathMode of kind === 'motionArm' ? ['auto','manual'] : ['auto']){
        const opts = {area,pathMode,seed:1,attempts:1,brief:'user'};
        const {limits,ladders} = await studioPlan(kind,opts);
        const selected = tasks(ladders);
        assert.equal(limits.label, motionPlanLabel(kind,opts));
        assert.equal(limits.maxModelRequests,single?2:4);
        assert.equal(selected.length,single?1:2);
        if(single){
          assert.equal(selected[0].id,area);
          seen.add(Number.parseInt(label,10));
        }
      }
    }
  }
  assert.deepEqual([...seen].sort((a,b)=>a-b),[1,2,3,4,5,6,7,8,9,10]);
  await assert.rejects(studioPlan('motionCell',{area:'unknown'}));
});

test('KI-Labor · R6-Auswertung trennt Varianten und zeigt offene Aufgaben',async()=>{
  const { frontierChartRow, frontierChartComparisons } = await import('../ai/lab-frontier-chart-data.mjs');
  const { benchmarkOverview } = await import('../ai/lab-benchmark-overview.mjs');
  const { renderBenchmarkOverview } = await import('../src/cad-ai-lab-benchmark-overview.js');
  const reports=[];
  for(const area of ['','shift']) for(const seed of [1,2]){
    const {limits,ladders}=await studioPlan('motionCell',{area,seed});
    const id=limits.version+'-'+seed;
    const domains=[...ladders].map(([key,l],i)=>({id:key,stages:[{taskId:l.tasks[0].id,outcome:i?'open':'passed',metrics:{first:i?'error':'passed',evaluated:i?0:1,solved:i?0:1,corrected:0,mean:i?null:100}}]}));
    const simpleRun={id,status:'finished',kind:'motionCell',model:'test',efforts:['medium'],plan:{...limits,domains:Object.fromEntries(ladders)},domains};
    reports.push({id,campaign:id,mode:'live',simpleRun,benchmark:{id:domains[0].id,version:limits.version},
      task:'A',taskId:domains[0].stages[0].taskId,connection:{model:'test'},caseIds:['a'],level:1,effort:'medium',
      outcome:'passed',history:[{level:1,effort:'medium',passed:1,finished:1}]});
  }
  const runs=benchmarkRunsFromReports(reports);
  assert.equal(benchmarkPlans(runs).length,4);
  const charts=reports.map(frontierChartRow);
  assert.ok(charts.every(r=>r.studio==='motionCell'&&r.planLabel));
  assert.equal(frontierChartComparisons(charts).length,4);
  const host={};
  renderBenchmarkOverview(host,benchmarkOverview(runs));
  assert.match(host.innerHTML,/1 offen/);
  assert.doesNotMatch(host.innerHTML,/NaN/);
});

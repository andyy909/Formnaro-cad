import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { createCadController } from '../src/cad-controller.js';
import { engineeringTasks, runEngineering } from '../src/cad-lab-engineering.js';

function controller() {
  const native = new Worker(new URL('./fixtures/cad-node-worker.mjs', import.meta.url));
  const adapter = {
    postMessage: (data) => native.postMessage(data),
    terminate: () => native.terminate(),
  };
  native.on('message', data => adapter.onmessage?.({ data }));
  native.on('error', error => adapter.onerror?.(error));
  return createCadController({ createWorker: () => adapter });
}

const runtime = () => ({ signal: new AbortController().signal, createController: controller });
import { assemblyCommands, assemblyTasks } from '../src/cad-lab-assemblies.js';
const tasks = [...engineeringTasks(3, 'goal'), ...assemblyTasks(3, 'goal')];
for (const task of tasks) {
  test(task.label, async () => {
    const { checks, input } = await runEngineering(task, runtime());
    assert.deepEqual(input.prompts, [task.prompt]);
    assert.deepEqual(checks.filter(c => !c.passed), []);
    assert.ok(checks.at(-1).label.startsWith('Undo'));
    if (task.axes) {
      assert.equal(checks.filter(c => c.label.includes('Lage und Orientierung')).length, 5);
      const distances = checks.filter(c => c.label.includes('2 mm Spiel'));
      assert.equal(distances.length, task.axes.length * 5);
      assert.ok(distances.every(c => Number.isFinite(c.actual) && c.actual >= 1.99));
    }
  });
}

test('Variante und Hilfestufe wirken reproduzierbar auf alle Aufträge', () => {
  assert.equal(new Set(tasks.map(task => task.id)).size, 16);
  assert.deepEqual([...engineeringTasks(3, 'goal'), ...assemblyTasks(3, 'goal')], tasks);
  const larger = [...engineeringTasks(4, 'goal'), ...assemblyTasks(4, 'goal')];
  const precise = [...engineeringTasks(3, 'precise'), ...assemblyTasks(3, 'precise')];
  tasks.forEach((task, i) => {
    assert.notEqual(task.prompt, larger[i].prompt);
    assert.ok(precise[i].prompt.startsWith(task.prompt));
  });
});

async function answer(task, respond) {
  let cad;
  const { checks } = await runEngineering(task, {
    ...runtime(), createController: () => (cad = controller()),
    generate: async () => ({ revision: cad.revision(), commands: respond(cad.snapshot().nodes) }),
  });
  assert.equal(checks.at(-1).passed, true);
  assert.ok(checks.at(-1).label.startsWith('Undo'));
  return checks.filter(c => !c.passed).map(c => c.label);
}

test('Versetzter Drehpunkt scheitert trotz korrekter Gelenkart, Grenzen und Winkel', async () => {
  const task = tasks.find(t => t.id === 'motion-swing');
  const [{ min, max, value }] = task.axes;
  const failures = await answer(task, ([base, arm]) => [
    { op: 'joint', action: 'create', joint: {
      id: 'pivot', kind: 'revolute', parentId: base.id, childId: arm.id,
      origin: [6, 0, 8], axis: [0, 0, 1], limits: { min, max },
    } },
    { op: 'joint', action: 'move', values: [{ jointId: 'pivot', value }] },
  ]);
  assert.equal(failures.filter(label => label.includes('Lage und Orientierung')).length, 5);
});

test('Alternativer Adapter mit runder Öffnung besteht, blockierter Zugang scheitert', async () => {
  const task = tasks.find(t => t.id === 'free-adapter');
  const h = task.design.size[2];
  const adapter = (diameter) => [
    { op: 'create', type: 'box', as: 'body', size: [64, 26, h], pos: [0, 0, h / 2], solid: true },
    ...[-25, 0, 25].map((x, i) => {
      const d = x === 0 ? diameter : 5;
      return { op: 'create', type: 'cylinder', as: 'cut' + i, size: [d, d, h + 2], pos: [x, 0, h / 2], solid: false };
    }),
    { op: 'group', targets: ['$body', '$cut0', '$cut1', '$cut2'], name: 'Runder Zugang' },
  ];
  assert.deepEqual(await answer(task, () => adapter(22)), []);
  assert.deepEqual(await answer(task, () => adapter(20)), ['Freiraum Ø22 bei (0,0,0)']);
});


test('Freie Baugruppe · echte Alternativform zulässig, fehlende Bohrung und falscher Drehpunkt fallen auf', async () => {
  const task = assemblyTasks(1, 'user')[2];
  const make = () => assemblyCommands(task.assembly);
  const alternative = make();
  alternative[0].size[0] -= 2;
  assert.deepEqual(await answer(task, () => alternative), []);
  const faulty = make();
  faulty.find(c => c.as === 'cut2_2').pos[0] += 1;
  faulty.at(-1).joint.origin = [0, 0, 14];
  const failures = await answer(task, () => faulty);
  assert.ok(failures.some(x => x.includes('Bohrung und Wand')));
  assert.ok(failures.some(x => x.includes('Lage und Orientierung')));
});

test('Greiferträger · keine freie Achse, alle Paare in elf Stellungen', async () => {
  const task = assemblyTasks(1, 'user')[3];
  const { checks } = await runEngineering(task, runtime());
  assert.deepEqual(checks.filter(c => !c.passed), []);
  assert.equal(checks.filter(c => c.label.includes('Mindestabstand') && c.actual >= 1.99).length, 11);
  const failures = await answer(task, () => assemblyCommands(task.assembly).slice(0, -1));
  assert.ok(failures.some(x => x.includes('Gelenkkette')));
});

import { planarCommands, planarTasks, sweptGap } from '../src/cad-lab-planar.js';

for (const task of planarTasks()) {
  test('Ebene Mechanismen · ' + task.label, async () => {
    const { checks } = await runEngineering(task, runtime());
    assert.deepEqual(checks.filter(c => !c.passed), []);
    const sweeps = checks.filter(c => c.label.startsWith('Abstand ·'));
    assert.equal(sweeps.length, (task.planar.setup.length - 1) * 2 + (task.planar.sequential ? 5 : 1));
    assert.ok(sweeps.every(c => c.actual.lowerBound >= 0.99));
  });
}

test('Engstelle zwischen Stützstellen erkannt, unklare Intervalle sind kein Erfolg', async () => {
  const { signal } = runtime();
  assert.equal((await sweptGap(t => 1000 * Math.abs(t - 0.291), 1000, signal)).status, 'collision');
  assert.equal((await sweptGap(() => 1, 2000, signal)).status, 'unresolved');
});

test('Drehpunkt bleibt frei, Kollision auf dem Weg trotz freier Endlagen wird erkannt', async () => {
  const task = planarTasks()[3];
  const failures = await answer(task, ([base]) => planarCommands(task.planar, base.id, [4, 3]));
  assert.ok(failures.includes('Abstand · Rechts zu Pfosten 3'));
  assert.ok(!failures.some(l => l.includes('Zielfenster')));
  const gate = planarTasks()[0];
  assert.deepEqual(await answer(gate, ([base]) => planarCommands(gate.planar, base.id, [1, 2])), []);
});

import { gapEvaluator, referenceRoute, routeCommands, routeTasks, runRoute } from '../src/cad-lab-routing.js';

import { returnTasks } from '../src/cad-lab-return-paths.js';

for (const task of [...routeTasks(), ...returnTasks()]) {
  test(task.category + ' · ' + task.label, async () => {
    const { checks } = await runRoute(task,runtime());
    assert.deepEqual(checks.filter(c=>!c.passed),[]);
    assert.equal(checks.filter(c=>c.label.includes('Kontrollabstand')).length,referenceRoute(task.route).length);
  });
}

async function routeFailures(task,points) {
  const {checks}=await runRoute(task,{...runtime(),generate:async args=>({
    revision:args.scene.revision,commands:routeCommands(points),
  })});
  assert.ok(checks.at(-1).label.startsWith('Undo'));
  assert.ok(checks.at(-1).passed);
  return checks.filter(c=>!c.passed);
}

test('Bewegungsplanung · Endlage allein genügt nicht',async()=>{
  for (const t of routeTasks()) {
    const misses=await routeFailures(t,[[300,0,0]]);
    assert.ok(misses.some(c=>c.actual?.status==='collision'));
    assert.ok(!misses.some(c=>c.label.includes('Kontrollabstand')));
  }
});

test('Bewegungsplanung · unabhängige Antworten und fehlender Prüfhalt',async()=>{
  const t=routeTasks()[3], path=referenceRoute(t.route);
  path.splice(2,1);
  const errors=await routeFailures(t,path);
  assert.deepEqual(errors.map(c=>c.label),['Prüfstation als eigener Zwischenhalt']);
  const other=routeTasks(2)[1], detour=referenceRoute(other.route);
  detour.unshift([0,0,90]);
  assert.deepEqual(await routeFailures(other,detour),[]);
});

test('Bewegungsplanung · falsch angenommene Übersetzung lässt Last B anstoßen',async()=>{
  const t=routeTasks()[3], points=referenceRoute(t.route);
  for (const p of points) if (p[2]===180) p[2]=0;
  const misses=await routeFailures(t,points);
  assert.ok(misses.some(c=>c.actual?.status==='collision' && c.actual.load==='B'));
  assert.ok(misses.every(c=>!c.label.includes('Kontrollabstand')));
});

test('Rückwärtsplanung · Abkürzungen schneiden Wände auch bei gültigen Endpunkten',async()=>{
  for (const task of returnTasks()) {
    const path=referenceRoute(task.route);
    // Drop the withdrawal after the first stop or the first return bend.
    path.splice(task.route.stops ? (task.route.stops.length===1 ? 1 : 2) : 3,1);
    const misses=await routeFailures(task,path);
    assert.ok(misses.some(c=>c.actual?.status==='collision'),task.label);
  }
});

test('Rückwärtsplanung · an den Buchten vorbeifahren oder Reihenfolge vertauschen',async()=>{
  const t=returnTasks()[2], path=referenceRoute(t.route);
  for (const alternate of [path.slice(3),[...path.slice(3,6),...path.slice(0,3),...path.slice(6)]]) {
    const errors=await routeFailures(t,alternate);
    assert.deepEqual(errors.map(c=>c.label),['Prüfbuchten in der geforderten Reihenfolge']);
  }
});

test('Rückwärtsplanung · beide Anschläge gelten auch auf freier Fläche',async()=>{
  for (const [index,angle] of [[0,-36],[1,85],[2,175],[3,-86]]) {
    const task=returnTasks()[index];
    await assert.rejects(runRoute(task,{...runtime(),generate:async args=>({
      revision:args.scene.revision,commands:routeCommands([[0,0,angle],...referenceRoute(task.route)]),
    })}),{code:'JOINT_LIMIT'},task.label);
  }
});

test('Rückwärtsplanung · andere Lösung und zu geringer Abstand ohne Durchdringung',async()=>{
  const task=returnTasks(7)[0], path=referenceRoute(task.route);
  path[1]=[24,0,0];
  path[2]=[24,23,0];
  assert.deepEqual(await routeFailures(task,path),[]);
  path[2][1]=19.9;
  path[3][1]=19.9;
  assert.ok((await routeFailures(task,path)).some(c=>c.actual?.status==='collision' &&
    Math.abs(c.actual.smallest-0.9)<1e-6));
});

import { cycleSeconds, matchTasks, finalTasks } from '../src/cad-lab-motion-match.js';
const match = seed => matchTasks(seed,'user',routeTasks(seed));
for (const task of [...match(1), ...finalTasks()]) {
  test('Modellvergleich · '+task.label,async()=>{
    const {checks}=await runRoute(task,runtime());
    assert.deepEqual(checks.filter(c=>!c.passed),[]);
    assert.ok(checks.at(-1).label.startsWith('Undo'));
  });
}

test('Modellvergleich · weder konstant quer noch konstant hochkant durch beide Sperren',()=>{
  for (const seed of [1,2,7,8,9999]) for (const {route} of match(seed).slice(6)) {
    const gap=gapEvaluator(route);
    const [first,second,third]=referenceRoute(route);
    assert.ok(gap([first[0],second[1]/2,0]).distance===0);
    assert.ok(gap([(route.level===7 ? 150 : 70)+16,third[1],first[2]]).distance===0);
    for (const wall of route.walls) assert.ok(wall[0]<wall[1] && wall[2]<wall[3]);
    if (seed!==1) continue;
    // At a symmetric opening's mid-plane, centering maximizes clearance.
    // Even the left load alone needs incompatible angles. A half degree
    // moves a corner by less than 0.095 mm. Rectangles repeat after 180°.
    const left=gapEvaluator({...route,loads:[route.loads[0]]});
    for (let a=0;a<180;a++) {
      const along=left([first[0],second[1]/2,a]).distance;
      const across=left([(route.level===7 ? 150 : 70)+16,third[1],a]).distance;
      assert.ok(Math.min(along,across)<0.89,'stationary angle '+a);
    }
  }
});

test('Modellvergleich · Achszeiten überlappen, gültiger Umweg sprengt den Takt',async()=>{
  assert.equal(cycleSeconds([[60,32,180],[60,0,180]]),2);
  const t=match(1).at(-1), path=referenceRoute(t.route);
  path.unshift([0,0,-450],[0,0,0]);
  const errors=await routeFailures(t,path);
  assert.equal(errors.length,1);
  assert.match(errors[0].label,/Fahrzeit/);
});

test('Finale · Nennwinkel und einzeln ausgeführte Bewegungen sind keine Abkürzung',async()=>{
  for (const t of finalTasks().filter(t=>t.route.teeth[0]===37)) {
    const nominal=referenceRoute(t.route).map(([x,y,a])=>[x,y,Math.round(a/90)*90]);
    const gap=gapEvaluator(t.route);
    assert.ok(Array.from({length:27},(_,i)=>gap([nominal[0][0],3+i,nominal[0][2]]).distance)
      .some(distance=>distance<0.99));
  }
  const timed=finalTasks()[1];
  const straight=referenceRoute(timed.route).map(([x,y,a])=>[x,Math.round(y/32)*32,a]);
  const errors=await routeFailures(timed,straight);
  assert.equal(errors.length,1);
  assert.match(errors[0].label,/Fahrzeit/);
});

test('Bahnplaner · echte Analyse und unabhängige native Prüfung aller fünfzehn Aufgaben',async()=>{
  for (const task of [...match(1),...finalTasks()]) {
    const {limit,maxSeconds,station}=task.route;
    const options={goal:[300,0,0],maxSteps:limit,clearance:1,
      ...(maxSeconds?{maxSeconds}:{}),...(station?{stops:[[150,0,0]]}:{})};
    let calls=0;
    const {checks,input}=await runRoute(task,{...runtime(),generate:async args=>{
      calls++;
      assert.ok(args.context.analysisContract.planJointPath.includes('planJointPath'));
      const revision=args.scene.revision;
      if(calls===1)return {revision,analysis:[{id:'path',engine:'app',kind:'planJointPath',options}]};
      const r=args.analysisResults?.[0]?.results?.[0]?.value;
      assert.equal(r?.status,'clear',task.id+' '+JSON.stringify(r??args.correction));
      assert.ok(r.lowerBound>=1);
      return {revision,commands:routeCommands(r.points)};
    }});
    assert.equal(calls,2);
    assert.equal(input.pathReports[0].status,'clear');
    assert.deepEqual(checks.filter(c=>!c.passed),[],task.id);
  }
});

import { planJointPath } from '../src/cad-joint-path.js';
async function gantryFixture(task) {
  let snapshot;
  await runRoute(task,{...runtime(),previewOnly:true,createController(){
    const cad=controller();
    return {...cad,snapshot(){
      const project=cad.snapshot();
      if(project.joints?.gears?.length)snapshot=structuredClone(project);
      return project;
    }};
  }});
  return snapshot;
}

test('Bahnplaner · Zwischenkollision, zu wenig Abstand, Anschlag B und unveränderte Szene',async()=>{
  const project=await gantryFixture(returnTasks()[1]), copy=structuredClone(project);
  const goal=[300,0,0], probe=points=>planJointPath(project,{goal,points});
  const straight=await probe([goal]);
  assert.equal(straight.status,'collision');
  assert.equal(straight.step,1);
  assert.ok(straight.at>0 && straight.at<1);
  const near=await probe([[0,30,84],[175,30,84],[175,0,84],[95,0,84],[95,-30,84],[300,-30,84],goal]);
  assert.equal(near.status,'clearanceViolation');
  assert.equal(near.step,5);
  assert.equal(near.load,project.nodes[4].id);
  assert.ok(near.distance<1);
  assert.equal((await probe([[0,0,85],goal])).status,'jointLimit');
  await assert.rejects(planJointPath(project,{goal},AbortSignal.abort()),{name:'AbortError'});
  await assert.rejects(planJointPath(project,{goal,clearance:-1}),{code:'JOINT_PATH_INPUT'});
  assert.deepEqual(project,copy);
});

test('Bahnplaner · unpassierbare Wand, verschobene Öffnung, freie Gelenknamen',async()=>{
  const project=await gantryFixture(match(1)[0]),goal=[300,0,0];
  const [x,y,a,b]=project.joints.joints;
  x.id='Schlitten';y.id='Quer';a.id='Drehung';b.id='Folge';
  Object.assign(project.joints.gears[0],{jointA:a.id,jointB:b.id});
  for(const n of project.nodes.slice(5))n.transform[13]+=21;
  const route=await planJointPath(project,{goal});
  assert.equal(route.status,'clear');
  assert.deepEqual(route.axes,['Schlitten','Quer','Drehung']);
  assert.ok(route.points.some(p=>p[1]>10));
  assert.equal((await planJointPath(project,{goal,maxSteps:1})).status,'stepLimit');
  assert.equal((await planJointPath(project,{goal,maxSeconds:0.1})).status,'timeLimit');
  // Closing the slot by translating one wall opens a bypass below it.
  project.nodes[5].transform[13]+=25;
  const bypass=await planJointPath(project,{goal});
  assert.equal(bypass.status,'clear');
  assert.ok(bypass.points.some(p=>p[1]<-15));
  // Both 48 mm walls now meet at Y=0, spanning the complete travel.
  project.nodes[5].transform[13]=-24;
  project.nodes[6].transform[13]=24;
  assert.equal((await planJointPath(project,{goal})).status,'noPathFound');
  project.nodes[3].recipe.type='cylinder';
  await assert.rejects(planJointPath(project,{goal}),{code:'JOINT_PATH_INPUT'});
});

test('Eigene Wegpunkte · blockiert automatische Planung auch in Analysepaketen, Korrektur erlaubt',async()=>{
  const task={...match(2)[0],pathMode:'manual'};
  const points=[[300,0,0]];
  let calls=0;
  const {input,checks}=await runRoute(task,{...runtime(),generate:async args=>{
    const revision=args.scene.revision;
    assert.match(args.context.analysisContract.planJointPath,/disabled/);
    const query={id:'p',engine:'app',kind:'planJointPath',options:{goal:points[0],points}};
    if(++calls===1)return {revision,analysis:[query,{...query,id:'q',options:{goal:points[0]}}]};
    if(calls===2){
      assert.match(JSON.stringify(args.correction),/deaktiviert/);
      assert.ok(!args.analysisResults?.length);
      return {revision,analysis:[query]};
    }
    assert.equal(args.analysisResults.length,1);
    return {revision,commands:routeCommands(points)};
  }});
  assert.equal(calls,3);
  assert.equal(input.pathMode,'manual');
  assert.equal(input.pathReports.length,1);
  assert.deepEqual(checks.filter(c=>!c.passed),[]);
});

import { planMotionProgram } from '../src/cad-motion-path.js';
import { compileProgram } from '../src/cad-motion-program.js';
test('Bahn im Pult · PTP-Entwurf mit gekoppelten Achsen folgt exakt allen geprüften Segmenten',async()=>{
  for (const task of [match(2)[4],match(3)[11],finalTasks(2)[2]]) {
    const project=await gantryFixture(task);
    project.joints.joints.reverse();
    const before=structuredClone(project);
    const options={goal:[300,0,0],...(task.route.station ? {stops:[[150,0,0]]} : {})};
    const {report,draft,programSeconds}=await planMotionProgram(project,options);
    assert.equal(report.status,'clear');
    assert.deepEqual(project,before);
    const {ranges,frames,jointIds,fps}=compileProgram(project,draft);
    assert.equal(programSeconds,(frames.length-1)/fps);
    assert.ok(programSeconds>report.seconds);
    const axes=report.axes.map(id=>jointIds.indexOf(id));
    const g=project.joints.gears[0];
    assert.equal(ranges.length,report.points.length);
    for(const {start,end,index} of ranges){
      const p=report.points[index-1]??[0,0,0],q=report.points[index];
      for(let f=start;f<=end;f++){
        const u=(f-start+1)/(end-start+1);
        const t=u**3*(10+u*(-15+6*u));
        for(const [i,j] of axes.entries())assert.ok(Math.abs(frames[f][j]-(p[i]+t*(q[i]-p[i])))<1e-8);
        assert.ok(Math.abs(frames[f][jointIds.indexOf(g.jointB)]+frames[f][axes[2]]*g.teethA/g.teethB)<1e-8);
      }
    }
    const blocked=await planMotionProgram(project,{...options,points:[options.goal]});
    assert.notEqual(blocked.report.status,'clear');
    assert.equal(blocked.draft,undefined);
    await assert.rejects(planMotionProgram(project,options,AbortSignal.abort()),{name:'AbortError'});
  }
});

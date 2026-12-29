import test from 'node:test';
import assert from 'node:assert/strict';
import { runtime } from './fixtures/lab-runtime.mjs';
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

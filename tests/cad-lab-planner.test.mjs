import test from 'node:test';
import assert from 'node:assert/strict';
import { controller, runtime } from './fixtures/lab-runtime.mjs';
import { routeCommands, routeTasks, runRoute } from '../src/cad-lab-routing.js';

import { returnTasks } from '../src/cad-lab-return-paths.js';
import { matchTasks, finalTasks } from '../src/cad-lab-motion-match.js';
const match = seed => matchTasks(seed,'user',routeTasks(seed));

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

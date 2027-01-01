import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { createCadController } from '../src/cad-controller.js';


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

import { r6HeightOffset } from '../src/cad-teach-spatial.js';
import { createCadJoint } from '../src/cad-joints-data.js';
import { openFnpack } from '../backend/fnpack.cjs';
import { planMotionProgram } from '../src/cad-motion-path.js';
import { planJointPath } from '../src/cad-joint-path.js';
import { spatialGeometry } from '../src/cad-spatial-path.js';
import { spatialTasks, runSpatialArm, armCommands } from '../src/cad-lab-spatial-arm.js';
import { Matrix4,Vector3 } from 'three';
async function atlas(){
 const file=await openFnpack('packaging/examples/atlas-r6.fnpack');
 try{return file.index.project}finally{await file.close()}
}
test('R6 · räumlicher Planer, echte Zahnradgruppen, Schlitten und native Stellungen',async()=>{
 const p=await atlas();
 const copy=structuredClone(p);
 for(const task of spatialTasks()){
  const opt={...structuredClone(task.spatial),obstacles:[]};
  for(const zone of opt.zones) zone.center[2]+=r6HeightOffset(p);
  const direct=await planJointPath(p,{...opt,points:[opt.goal]});
  assert.equal(direct.status,'envelopeBlocked');
  const {report,draft,programSeconds}=await planMotionProgram(p,opt);
  assert.equal(report.status,'clear');
  assert.ok(report.lowerBound>=opt.clearance);
  assert.ok(programSeconds>report.seconds);
  assert.ok(report.points.length>1);
  assert.equal(report.scope.cablesExcluded,true);
  // The two fixed cable outlets travel with the upper arm and A5 support.
  assert.equal(report.scope.movingBodies,284);
  assert.equal(draft.steps.length,report.points.length);
  assert.deepEqual(report.points.at(-1),opt.goal);
  assert.equal((await planJointPath(p,{...opt,points:report.points})).status,'clear');
  assert.equal((await planJointPath(p,{...opt,points:report.points,maxSteps:1})).status,'stepLimit');
  const check=spatialGeometry(p,opt);
  for(const q of report.points){
   const native=check.native(q),poses=check.positions(q);
   for(const body of check.bodies){
    const j=p.joints.joints.find(j=>j.id===body.id);
    const move=native.placements.find(v=>v.rootId===j.childId);
    const delta=move?new Matrix4().fromArray(move.delta):new Matrix4();
    const predicted=poses.get(body);
    assert.ok(body.center.clone().applyMatrix4(delta).distanceTo(predicted.center)<1e-5,body.id);
    for(let i=0;i<3;i++)assert.ok(new Vector3().setFromMatrixColumn(delta,i).distanceTo(predicted.axes[i])<1e-6);
   }
  }
 }
 assert.deepEqual(p,copy);
 assert.ok(!p.joints.joints.some(j => j.id === 'A7'));
 // Exercise the optional rail on a test assembly without shipping the workcell.
 const childId=p.joints.bases[0], parentId='test-rail';
 p.nodes.push({...structuredClone(p.nodes.find(n=>n.id===childId)),id:parentId});
 p.joints=createCadJoint(p,{id:'A7',kind:'prismatic',parentId,childId,origin:[0,0,0],axis:[1,0,0]});
 const railCopy=structuredClone(p);
 const rail={axes:['A7','A1'],goal:[40,12],obstacles:[],zones:[{center:[2000,0,500],size:[10,10,10]}]};
 assert.equal((await planJointPath(p,rail)).status,'clear');
 assert.equal((await planJointPath(p,{...rail,goal:[2000,12]})).status,'jointLimit');
 await assert.rejects(planJointPath(p,{...rail,axes:['A2','M2']}),/Gruppe/);
 await assert.rejects(planJointPath(p,{...rail,obstacles:[p.joints.joints.find(j=>j.id==='A1').childId]}),/bewegt/);
 await assert.rejects(planJointPath(p,{...rail,zones:[]}),/Hindernis/);
 await assert.rejects(planJointPath(p,{...rail,points:[]}),/Achsen/);
 await assert.rejects(planJointPath(p,rail,AbortSignal.abort()),{name:'AbortError'});
 assert.deepEqual(p,railCopy);
});
test('Arm · manuelle Messung kann keine automatische Route anfordern',async()=>{
 const task={...spatialTasks()[0],pathMode:'manual'};
 let calls=0;
 const {checks}=await runSpatialArm(task,{...runtime(),generate:async args=>{
  const revision=args.scene.revision;
  if(++calls===1)return {revision,analysis:[{id:'p',engine:'app',kind:'planJointPath',options:{}}]};
  assert.match(args.correction,/Wegpunkte/);
  assert.ok(!args.analysisResults?.length);
  return {revision,commands:armCommands([task.spatial.goal])};
 }});
 assert.equal(calls,2);
 assert.ok(checks.some(c=>!c.passed&&c.actual?.status==='envelopeBlocked'));
});
test('Arm · kompakter Auftrag, optionale Berechnung, native Auswertung und Undo',async()=>{
 for(const t of spatialTasks()){
  const task={...t,pathMode:'auto'};
  let calls=0;
  const {checks,input}=await runSpatialArm(task,{...runtime(),generate:async args=>{
   const revision=args.scene.revision;
   assert.ok(JSON.stringify([args.context,args.scene]).length<3000);
   if(++calls===1)return {revision,analysis:[{id:'p',engine:'app',kind:'planJointPath',options:{}}]};
   const v=args.analysisResults[0].results[0].value;
   assert.equal(v.status,'clear');
   return {revision,commands:armCommands(v.points)};
  }});
  assert.equal(calls,2);
  assert.ok(checks.every(c=>c.passed));
  assert.deepEqual(input.executed.points,input.pathReports[0].points);
 }
});

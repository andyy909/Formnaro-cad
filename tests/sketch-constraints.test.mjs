import test from 'node:test';
import assert from 'node:assert/strict';
import {solveSketchConstraints,sketchConstraintResiduals,sketchQR} from '../src/sketch-constraints-solver.js';
import {validateSketchConstraints,upgradeSketchConstraints} from '../src/sketch-constraints-data.js';
import {alignSketchPoints,sketchContourHandles} from '../src/sketch-align.js';
import {assertSketchScaleMaintained} from '../src/sketch-scale-target.js';
import {createSketchViewCache} from '../src/sketch-view-cache.js';
import {cadSketchExpression,resolveCadSketch} from '../src/cad-sketch.js';
import {resolveSketch} from '../src/mesh-engine/mesh-sketch.js';
import {profilePrimitive} from '../src/sketch-profile.js';
import {createCadProject,serializeCadProject,parseCadProject} from '../src/cad-project.js';
import {sketchElementDimensions,dimensionSketchElement} from '../src/sketch-tools.js';
const line=(id,start=[0,0],end=[10,3])=>({id,type:'line',start,end,construction:true}),circle=(id,center=[0,0],diameter=10)=>({id,type:'circle',center,diameter,construction:true}),ref=(element,point)=>({element,...(point?{point}:{})});
const draft=(elements,constraints=[])=>({version:3,kind:'profile',variables:[],dimensions:{height:'3'},elements,loops:[],constraints});
const c=(type,refs,value)=>({id:type+crypto.randomUUID(),type,refs,...(value!==undefined?{value}:{})});
function solved(s,options){const result=solveSketchConstraints(s,options);assert.equal(result.ok,true,JSON.stringify(result));assert.ok(sketchConstraintResiduals(result.sketch).rows.every(row=>Math.abs(row.value)<1e-7));return result;}
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} != ${b}`);
test('pivoted QR detects dependent rows and solves a badly ordered rank deficient system',()=>{const q=sketchQR([[0,2,4],[0,1,2],[0,3,6]],[6,3,9]);assert.equal(q.rank,1);near(2*q.x[1]+4*q.x[2],6);});
test('horizontal/vertical and fixed geometry solve together; last valid draft is not mutated',()=>{const s=draft([line('a'),line('b',[4,1],[9,12])],[c('horizontal',[ref('a')]),c('vertical',[ref('b')])]),before=JSON.stringify(s),r=solved(s);assert.equal(JSON.stringify(s),before);near(Number(r.sketch.elements[0].start[1]),Number(r.sketch.elements[0].end[1]));assert.ok(r.degreesOfFreedom>0);});
for(const type of ['parallel','perpendicular','equalLength'])test(type+' with independent endpoints and redundant constraints',()=>{const a=line('a',[0,0],[10,0]),b=line('b',[1,5],[7,13]);const r=solved(draft([a,b],[c('fixed',[ref('a')],{start:a.start,end:a.end}),c(type,[ref('a'),ref('b')]),c(type,[ref('a'),ref('b')])]));assert.ok(r.rank>0);});
for(const type of ['equalRadius','concentric'])test(type+' preserves circle types',()=>{solved(draft([circle('a'),circle('b',[15,7],6)],[c(type,[ref('a'),ref('b')])]));});
test('symmetry across an oblique fixed line',()=>{const axis=line('axis',[0,0],[10,10]),s=draft([axis,circle('a',[4,1]),circle('b',[2,7])],[c('fixed',[ref('axis')],{start:axis.start,end:axis.end}),c('symmetric',[ref('a','center'),ref('b','center'),ref('axis')])]);solved(s);});
test('point coincidence and fixed point, driving distance and line angle',()=>{const a=line('a',[0,0],[8,5]),b=circle('b',[3,3]);const s=draft([a,b],[c('fixed',[ref('a','start')],[0,0]),c('coincident',[ref('a','end'),ref('b','center')]),c('distance',[ref('a','start'),ref('b','center')],'20'),c('angle',[ref('a')],'30')]);const r=solved(s);near(Number(r.sketch.elements[0].end[0]),20*Math.cos(Math.PI/6));});
test('named dimensional formulas remain symbolic, change geometry only on solve and coordinate formulas are hard',()=>{const s=draft([line('a',['anchor','0'],[8,2])],[c('horizontal',[ref('a')]),c('length',[ref('a')],'width')]);s.variables=[{name:'anchor',value:'2'},{name:'width',value:'30'}];const r=solved(s);assert.equal(r.sketch.elements[0].start[0],'anchor');assert.equal(r.sketch.constraints[1].value,'width');near(Math.abs(Number(r.sketch.elements[0].end[0])-2),30);r.sketch.variables[1].value='40';const t=solved(r.sketch);near(Math.abs(Number(t.sketch.elements[0].end[0])-2),40);});
test('dimension editor reopens the symbolic driving value and edits the same stable relation',()=>{const s=draft([line('a',[0,0],[10,0])],[c('length',[ref('a')],'width')]);s.variables=[{name:'width',value:'10'}];assert.equal(sketchElementDimensions(s,'a').length,'width');const id=s.constraints[0].id,edited=dimensionSketchElement(s,'a','length','width*2');assert.equal(edited.constraints.length,1);assert.equal(edited.constraints[0].id,id);assert.equal(edited.constraints[0].value,'width*2');solved(edited);});
test('contradictions, invalid refs, expression cycles and timeout return the exact last valid draft',()=>{const valid=draft([line('a',[0,0],[10,0])],[c('horizontal',[ref('a')])]);for(const change of [s=>s.constraints.push(c('fixed',[ref('a')],{start:[0,0],end:[10,3]})),s=>s.constraints.push(c('length',[ref('missing')],'10')),s=>s.variables.push({name:'x',value:'x'})]){const s=structuredClone(valid);change(s);const result=solveSketchConstraints(s,{lastValid:valid});assert.equal(result.ok,false);assert.deepEqual(result.sketch,valid);}let time=0;const result=solveSketchConstraints(valid,{lastValid:valid,now:()=>time+=500});assert.equal(result.code,'SKETCH_SOLVER_TIMEOUT');assert.deepEqual(result.sketch,valid);});
test('only a connected component changes; unrelated construction entities remain byte exact',()=>{const s=draft([line('a'),line('b',[40,20],[60,20]),circle('unrelated',[123,456],7)],[c('horizontal',[ref('a')]),c('coincident',[ref('a','end'),ref('b','start')])]);const r=solved(s,{affected:['a']});assert.deepEqual(new Set(r.affected),new Set(['a','b']));assert.deepEqual(r.sketch.elements[2],s.elements[2]);});
test('line/circle and external/internal circle tangents; extensions are not accepted as contact',()=>{for(const [elements,mode]of [[[line('a',[-20,0],[20,0]),circle('b',[0,6],10)],undefined],[[circle('a',[0,0],10),circle('b',[12,0],6)],'external'],[[circle('a',[0,0],20),circle('b',[6,0],6)],'internal']]){const relation=c('tangent',[ref('a'),ref('b')]);if(mode)relation.mode=mode;solved(draft(elements,[relation]));}const s=draft([line('a',[0,0],[1,0]),circle('b',[10,5],10)],[c('tangent',[ref('a'),ref('b')])]);assert.equal(solveSketchConstraints(s).ok,false);});
test('arc equal radius and dimensional radius use actual circumcircle',()=>{const arc={id:'a',type:'arc',start:[5,0],through:[0,5],end:[-5,0],construction:true};solved(draft([arc,circle('b',[0,20],8)],[c('equalRadius',[ref('a'),ref('b')]),c('radius',[ref('a')],'6')]));});
test('strict v3 limits and foreign fields reject; max iterations cannot exceed 80',()=>{const s=draft([line('a')]);for(const change of [x=>x.foreign=true,x=>x.constraints=Array.from({length:257},(_,i)=>({...c('horizontal',[ref('a')]),id:String(i)})),x=>x.elements=Array.from({length:129},(_,i)=>line(String(i))),x=>x.constraints=[c('horizontal',[{element:'a',point:'start'}])]]){const copy=structuredClone(s);change(copy);assert.throws(()=>validateSketchConstraints(copy));}const r=solveSketchConstraints(draft([line('a')],[c('horizontal',[ref('a')])]),{maxIterations:0});assert.equal(r.ok,false);assert.equal(r.iterations,0);});
test('closed profile upgrade saves explicit joins, native and mesh consumers agree, false old version rejects',()=>{const elements=profilePrimitive('rectangle',[0,0],[20,10]),v2={...draft(elements),version:2,loops:[{id:'outer',role:'outer',elements:elements.map(e=>e.id)}]};delete v2.constraints;const v3=upgradeSketchConstraints(v2);assert.equal(v3.constraints.length,4);const r=solved(v3),native=resolveCadSketch(r.sketch),mesh=resolveSketch(r.sketch);near(native.area,200);near(mesh.area,200);assert.equal(native.sketch.version,3);const node={id:'mesh',kind:'mesh',name:'x',mesh:{verts:[0,0,0,1,0,0,0,1,0],triangles:[0,1,2]},transform:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],color:'#ffaa00',hidden:false,locked:false,layerId:'default',folderId:null};const empty=createCadProject();assert.equal(parseCadProject(serializeCadProject(empty)).version,5);assert.throws(()=>resolveCadSketch({...r.sketch,version:2}),/Felder/);});

test('Alignment preserves the full rectangle or rejects a conflicting fixed corner before commit',()=>{
 for(const fixed of [false,true])for(const axes of ['x','y','xy']){
  const elements=profilePrimitive('rectangle',[4,3],[24,13]);
  const sketch=upgradeSketchConstraints({version:2,kind:'profile',variables:[],dimensions:{height:'3'},elements,
   loops:[{id:'outer',role:'outer',elements:elements.map(e=>e.id)}]});
  if(fixed)sketch.constraints.push({id:'f',type:'fixed',refs:[ref(elements[0].id,'start')],value:[4,3]});
  const view=createSketchViewCache({resolve:resolveCadSketch,expression:cadSketchExpression});
  const handles=view.read(sketch).handles,points=handles.map(h=>h.point),before=structuredClone(sketch);
  const alignment=alignSketchPoints(sketch,{points,source:0,target:[0,0],axes,
   selected:sketchContourHandles(sketch,handles,0)},cadSketchExpression);
  const proposed=view.read(alignment.sketch);
  const result=solveSketchConstraints(alignment.sketch,{affected:elements.map(e=>e.id)});
  assert.equal(result.ok,true);
  const validate=()=>assertSketchScaleMaintained(proposed,view.read(result.sketch));
  if(fixed)assert.throws(validate,/Skizzenbedingungen/);
  else{
   validate();
   near(resolveCadSketch(result.sketch).area,200);
   assert.deepEqual(alignment.delta,[axes.includes('x')?-4:0,axes.includes('y')?-3:0]);
  }
  assert.deepEqual(sketch,before);
 }
});

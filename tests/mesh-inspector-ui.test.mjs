import test from 'node:test';
import assert from 'node:assert/strict';
import {meshSelectionGeometryDigest} from '../src/mesh-selection-data.js';
import {importRendererModule,installTestDocument} from './fixtures/renderer-test-support.mjs';

const {createCadMeshInspectorUI}=await importRendererModule(new URL('../src/cad-mesh-inspector-ui.js',import.meta.url));
function harness(service){
 const node={id:'mesh',kind:'mesh',name:'Diagnose',transform:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],layerId:'default',folderId:null,mesh:{verts:[0,0,0,10,0,0,0,10,0],triangles:[0,1,2]}},project={nodes:[node],layers:[{id:'default',hidden:false,locked:false}],folders:[]},controls=new Map(),notices=[];let selection=[{rootId:'mesh',path:[]}],overlay=null,options=null,focus=null;
 const control=id=>({id,value:id==='mesh-inspector-threshold'?'20':id==='mesh-inspector-focus-kind'?'boundary':'',checked:true,disabled:false,textContent:'',classList:{toggle(){}},innerHTML:'',setAttribute(){},querySelectorAll:()=>[]});
 const panel={hidden:true,setAttribute(){},addEventListener(){},remove(){},querySelector:s=>controls.get(s.slice(1)),set innerHTML(value){controls.clear();for(const m of value.matchAll(/id="([^"]+)"/g))controls.set(m[1],control(m[1]));}};
 const view={canvas:{parentElement:{append(){}}},allows:()=>true,meshInspectionAvailable:()=>true,setMeshInspection(r,o){overlay=r?structuredClone(r):null;options=o;},focusWorldPoints:p=>{focus=p;}};
 const restoreDocument=installTestDocument({createElement:()=>panel});
 let ui;
 try{
  ui=createCadMeshInspectorUI({getProject:()=>project,getSelection:()=>selection,view,toast:s=>notices.push(s),...(service?{service}:{})});
 }finally{
  restoreDocument();
 }
 return {ui,node,project,controls,notices,get overlay(){return overlay;},get options(){return options;},get focus(){return focus;},select:s=>{selection=s;},panel};
}
test('Inspector previews all boundary findings and closes without writing model/selection/protection data',async()=>{const h=harness();h.node.locked=true;h.node.metadata={meshProtection:{note:'unchanged sentinel'}};const before=structuredClone(h.project);await h.ui.open();assert.equal(h.ui.state().result.categories.boundary.count,3);assert.equal(h.overlay.categories.boundary.count,3);h.controls.get('mesh-inspector-show-boundary').checked=false;h.controls.get('mesh-inspector-show-boundary').onchange();assert.equal(h.options.enabled.includes('boundary'),false);h.ui.close();assert.equal(h.overlay,null);assert.deepEqual(h.project,before);h.ui.dispose();});
test('Cancel during asynchronous analysis aborts its signal and rejects a late report without publishing',async()=>{let resolve,signal;const h=harness({inspect:(_n,_r,o)=>{signal=o.signal;return new Promise(r=>resolve=r);},geometryDigest:async n=>meshSelectionGeometryDigest(n),cancel(){},dispose(){}}),opening=h.ui.open();assert.equal(h.ui.state().busy,true);h.ui.cancel();assert.equal(signal.aborted,true);resolve({objectId:'mesh',geometryDigest:meshSelectionGeometryDigest(h.node),categories:{}});await opening;assert.equal(h.ui.state(),null);assert.equal(h.overlay,null);});
test('Real geometry changes clear stale report and overlays; pose/style and inherited locks retain the diagnosis',async()=>{const h=harness();await h.ui.open();const digest=h.ui.state().result.geometryDigest;h.node.transform[12]=17;h.node.color='#334455';h.project.layers[0].locked=true;await h.ui.sync();assert.equal(h.ui.state().result.geometryDigest,digest);assert.ok(h.overlay);h.node.mesh.verts[0]+=.01;await h.ui.sync();assert.equal(h.ui.state(),null);assert.equal(h.overlay,null);assert.ok(h.notices.some(s=>s.includes('Netzgeometrie')));h.ui.dispose();});
test('Hidden/deleted source and changed object selection remove ephemeral diagnostic marks',async()=>{for(const change of [h=>{h.node.hidden=true;},h=>{h.project.nodes=[];},h=>{h.select([]);h.ui.selectionChanged();}]){const h=harness();await h.ui.open();change(h);await h.ui.sync();assert.equal(h.ui.state(),null);assert.equal(h.overlay,null);h.ui.dispose();}});
test('Invalid threshold preserves the previous report; explicit zero recalculates without changing geometry',async()=>{const h=harness(),before=structuredClone(h.node.mesh);await h.ui.open();const result=h.ui.state().result;h.controls.get('mesh-inspector-threshold').value='-1';assert.equal(await h.ui.calculate(),false);assert.deepEqual(h.ui.state().result,result);h.controls.get('mesh-inspector-threshold').value='0';await h.ui.calculate();assert.equal(h.ui.state().result.smallTriangleLimit,0);assert.deepEqual(h.node.mesh,before);h.ui.dispose();});
test('Finding navigation uses current world points, wraps safely, and depth visibility remains opt-in',async()=>{const h=harness();await h.ui.open();h.controls.get('mesh-inspector-focus-kind').value='boundary';h.ui.focus(0);assert.equal(h.focus.length,2);h.ui.focus(-1);assert.equal(h.ui.state().focusIndex,2);assert.equal(h.options.through,false);h.controls.get('mesh-inspector-through').checked=true;h.controls.get('mesh-inspector-through').onchange();assert.equal(h.options.through,true);h.ui.dispose();});

test('Switching to defect groups focuses the first group, then next and previous',async()=>{
 const h=harness();
 h.node.mesh={verts:[0,0,0,10,0,0,0,10,0,50,0,0,60,0,0,50,10,0],triangles:[0,1,2,3,4,5]};
 try{
  await h.ui.open();
  assert.equal(h.ui.state().result.defectGroups.length,2);
  const kind=h.controls.get('mesh-inspector-focus-kind');
  kind.value='defectGroup';
  kind.onchange();
  assert.equal(h.options.activeGroupIndex,0);
  assert.ok(h.focus.every(p=>p[0]<20));
  h.controls.get('mesh-inspector-next').onclick();
  assert.equal(h.options.activeGroupIndex,1);
  assert.ok(h.focus.every(p=>p[0]>=50));
  h.controls.get('mesh-inspector-previous').onclick();
  assert.equal(h.options.activeGroupIndex,0);
  assert.ok(h.focus.every(p=>p[0]<20));
 }finally{h.ui.dispose();}
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {createCadExportWorkflow} from '../src/cad-export-workflow.js';
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const node=(value='')=>({
  value, textContent:'', isConnected:true, checked:false, hidden:false,
  closest:()=>({hidden:false}), querySelectorAll:()=>[], querySelector:()=>null,
  addEventListener:()=>{}, removeEventListener:()=>{}, setAttribute:()=>{}, removeAttribute:()=>{},
});
function harness({
  download=async()=>{},
  format='stl',
  scope='all',
  unionChecked=false,
  selectedIds=[],
}={}){
  const gate=deferred(),nodes={},dialog={open:true,closes:0,close(){this.closes++;this.open=false;}};
  let modalSequence=0,capturedFormat=null,capturedOptions=null,downloadCalls=[];
  for(const id of ['export-format','export-scope','export-deflection','export-angle','export-status','export-confirm','export-union-meshes','export-union-label'])
    nodes[id]=node(id==='export-format'?format:id==='export-scope'?scope:'');
  nodes['export-union-meshes'].checked=unionChecked;
  nodes.modal=dialog;
  const controller={
    exportModel:async(options)=>{capturedFormat=options.format;capturedOptions=options;return gate.promise;},
  };
  const {exportDialog,exportModel}=createCadExportWorkflow({
   activeEasyKind:()=>null,getEasyDomainRevision:()=>0,project:()=>({name:'Synthetic'}),
   prepareDialog:()=>{},modal:()=>{modalSequence++;dialog.open=true;},getModalSequence:()=>modalSequence,$:id=>nodes[id],
   quality:{get:()=>({export:{deflection:.01,angleDegrees:5}})},
   workflowSettings:{get:()=>({export:{format,scope}})},
   safe:fn=>fn(),selected:()=>selectedIds.map(id=>({node:{id}})),controller,
   exportSvg:()=>gate.promise,download:async(...args)=>{downloadCalls.push(args);return download(...args);},
  });
  exportDialog();
  return {nodes,dialog,gate,exportModel,run:()=>nodes['export-confirm'].onclick(),
   replace(){nodes['export-status'].isConnected=false;nodes['export-status']=null;modalSequence++;dialog.open=true;},
   capture(){return {format:capturedFormat,options:capturedOptions};},
   downloads(){return downloadCalls;},
   setFormat(v){nodes['export-format'].value=v;nodes['export-format'].onchange();},
   setScope(v){nodes['export-scope'].value=v;nodes['export-scope'].onchange();},
   setUnion(v){nodes['export-union-meshes'].checked=v;},
  };
}
test('Standard: STL-Export ohne Vereinigungsoption lädt Datei herunter und schließt den Dialog',async()=>{
  const h=harness({format:'stl',scope:'all'});const pending=h.run();
  h.gate.resolve({data:new Uint8Array([1,2,3]),extension:'stl',mime:'model/stl'});await pending;
  assert.equal(h.downloads().length,1);assert.equal(h.dialog.closes,1);
  assert.equal(h.capture().format,'stl');assert.equal(h.capture().options.stlMode,undefined);
  assert.equal(h.nodes['export-union-label'].hidden,true);
});
test('STL-Auswahl mit Option: aktivierte Vereinigung übergibt stlMode und die ausgewählten IDs',async()=>{
  const h=harness({format:'stl',scope:'selection',selectedIds:['Teil A','Teil B']});h.setUnion(true);
  const pending=h.run();
  h.gate.resolve({data:new Uint8Array([1]),extension:'stl',mime:'model/stl'});await pending;
  assert.equal(h.capture().options.stlMode,'union-selected-meshes');
  assert.deepStrictEqual(h.capture().options.ids,['Teil A','Teil B']);
  assert.equal(h.downloads().length,1);assert.equal(h.dialog.closes,1);
});
test('STL-Auswahl mit Option: nicht aktiviert sendet keinen stlMode',async()=>{
  const h=harness({format:'stl',scope:'selection',selectedIds:['A','B']});const pending=h.run();
  h.gate.resolve({data:new Uint8Array([1]),extension:'stl',mime:'model/stl'});await pending;
  assert.equal(h.capture().options.stlMode,undefined);assert.equal(h.downloads().length,1);
});
test('Wechsel zu anderem Format: Union-Option ausgeblendet und kein stlMode',async()=>{
  const h=harness({format:'stl',scope:'selection',unionChecked:true});
  h.setFormat('step');
  assert.equal(h.nodes['export-union-label'].hidden,true);assert.equal(h.nodes['export-union-meshes'].checked,false);
  const pending=h.run();
  h.gate.resolve({data:new Uint8Array([1]),extension:'step',mime:'model/step'});await pending;
  assert.equal(h.capture().format,'step');assert.equal(h.capture().options.stlMode,undefined);
  assert.equal(h.dialog.closes,1);
});
test('Veraltete Auswahl während des Exports: kein Dateidownload, Dialog bleibt offen',async()=>{
  const h=harness({format:'stl',scope:'selection',selectedIds:['A','B'],unionChecked:true});
  const pending=h.run();h.replace();
  h.gate.resolve({data:new Uint8Array([1]),extension:'stl',mime:'model/stl'});await pending;
  assert.equal(h.downloads().length,0);assert.equal(h.dialog.closes,0);assert.equal(h.dialog.open,true);
});
test('Fehler ohne Dateidownload: fehlgeschlagene Union zeigt Grund und lädt nicht herunter',async()=>{
  const h=harness({format:'stl',scope:'selection',selectedIds:['A','B'],unionChecked:true});
  const pending=h.run();
  h.gate.reject(Object.assign(Error('Die Netzteile ergeben 2 getrennte Außenhüllen statt eines zusammenhängenden Körpers.'),{code:'STL_UNION_FAILED'}));
  await pending;
  assert.match(h.nodes['export-status'].textContent,/getrennte Außenhüllen/);
  assert.equal(h.downloads().length,0);assert.equal(h.dialog.closes,0);assert.equal(h.dialog.open,true);
});
test('Auswahl mit weniger als zwei Teilen zeigt verständlichen Grund ohne Download',async()=>{
  const h=harness({format:'stl',scope:'selection',selectedIds:['Einzeln'],unionChecked:true});
  const pending=h.run();
  h.gate.reject(Object.assign(Error('Druckmodus benötigt mindestens zwei sichtbare materielle Netzteile.'),{code:'STL_PRINT_SELECTION_REQUIRED'}));
  await pending;
  assert.match(h.nodes['export-status'].textContent,/mindestens zwei/);
  assert.equal(h.downloads().length,0);assert.equal(h.dialog.closes,0);
});
test('Sichtbare Warnungen: erfolgreiche Union mit Mängeln nennt betroffene Teile',async()=>{
  const h=harness({format:'stl',scope:'selection',selectedIds:['Teil A','Teil B'],unionChecked:true});
  const pending=h.run();
  h.gate.resolve({data:new Uint8Array([1]),extension:'stl',mime:'model/stl',
    warnings:[{partName:'Teil A',code:'STL_MESH_DIAGNOSIS',count:4},{partName:'Teil B',code:'STL_MESH_DIAGNOSIS',count:1}]});
  await pending;
  assert.match(h.nodes['export-status'].textContent,/STL gespeichert.*Teil A.*Teil B/);
  assert.equal(h.downloads().length,1);assert.equal(h.dialog.closes,0);
});
test('Kein unbeabsichtigter Durchlauf: Baugruppen-Export (STEP Assembly) nutzt keinen stlMode',async()=>{
  const h=harness({format:'step-assembly',scope:'all'});const pending=h.run();
  h.gate.resolve({data:new Uint8Array([1]),extension:'step',mime:'model/step'});await pending;
  assert.equal(h.capture().format,'step');assert.equal(h.capture().options.stlMode,undefined);
  assert.equal(h.nodes['export-union-label'].hidden,true);assert.equal(h.downloads().length,1);
  assert.equal(h.dialog.closes,1);
});
test('Late SVG failure after closing or replacing its dialog neither touches removed controls nor closes the replacement',async()=>{
  const h=harness({format:'svg'});const pending=h.run();h.replace();
  h.gate.reject(Object.assign(Error('Netz ist nicht geschlossen'),{code:'SVG_INVALID_MESH'}));await pending;
  assert.equal(h.dialog.closes,0);assert.equal(h.dialog.open,true);
});
test('Late successful export does not close a newer dialog',async()=>{
  const h=harness({format:'svg'});const pending=h.run();h.replace();
  h.gate.resolve({svg:'<svg/>'});await pending;assert.equal(h.dialog.closes,0);assert.equal(h.dialog.open,true);
});
test('An active export shows a known SVG error inline and only its own successful completion closes the dialog',async()=>{
  const h=harness({format:'svg'});const pending=h.run();
  h.gate.reject(Object.assign(Error('Offene Netze: passende Teile auswählen'),{code:'SVG_OPEN_MESH'}));await pending;
  assert.match(h.nodes['export-status'].textContent,/Offene Netze/);assert.equal(h.dialog.closes,0);
  const success=harness({format:'svg'}),saving=success.run();success.gate.resolve({svg:'<svg/>'});await saving;
  assert.equal(success.dialog.closes,1);
});
test('Closing the export while geometry is computed prevents a late file download for SVG and other formats',async()=>{
  for(const format of ['svg','step']){
    let live=true,downloads=0;
    const h=harness({format,download:async()=>{downloads++;}});
    const pending=h.exportModel(format,{current:()=>live});live=false;
    h.gate.resolve(format==='svg'?{svg:'<svg/>'}:{data:new Uint8Array([1]),extension:'step',mime:'model/step'});
    const result=await pending;assert.equal(result.canceled,true);assert.equal(downloads,0);
  }
});


test('Canceling the save keeps STL diagnosis out of the success message', async () => {
  const h = harness({ download: async () => ({ saved: false, canceled: true }) });
  const pending = h.run();
  h.gate.resolve({ data: new Uint8Array([1]), extension: 'stl', mime: 'model/stl',
    warnings: [{ partName: 'Offenes Netz', code: 'STL_MESH_DIAGNOSIS', count: 4 }] });
  await pending;
  assert.equal(h.nodes['export-status'].textContent, 'Export abgebrochen.');
  assert.equal(h.dialog.closes, 0);
});

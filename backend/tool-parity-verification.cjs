const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
async function verifyToolParity(win,{directory,files}={}){
 fs.mkdirSync(directory,{recursive:true});
 const checks=[],js=code=>win.webContents.executeJavaScript(code);
 // Pass values through the debugger protocol, never as part of the proof source.
 const debuggerApi=win.webContents.debugger;
 let windowId;
 async function callRenderer(functionDeclaration,...values){
  const {result,exceptionDetails}=await debuggerApi.sendCommand('Runtime.callFunctionOn',{
   objectId:windowId,functionDeclaration,arguments:values.map(value=>({value})),
   awaitPromise:true,returnByValue:true,
  });
  if(exceptionDetails)throw Error(exceptionDetails.exception?.description??exceptionDetails.text);
  return result.value;
 }
 async function proof(name,code,data=null){
  await callRenderer(`async function(phase,input){
   window.__toolParityPhase=phase;
   const a=window.__cadTest,p=window.__toolParity;
   const check=(ok,text)=>{if(!ok)throw Error(text);};
   {${code}}
  }`,name,data);
  checks.push(name);
 }
 const attached=win.webContents.debugger.isAttached();if(!attached)win.webContents.debugger.attach('1.3');
 let pressed=false;
 async function mouse(point,type='click'){
  const p={x:Math.round(point.x),y:Math.round(point.y)};for(const event of type==='down'?['mouseMoved','mousePressed']:type==='up'?['mouseMoved','mouseReleased']:['mouseMoved','mousePressed','mouseReleased']){if(event==='mousePressed')pressed=true;if(event==='mouseReleased')pressed=false;await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{...p,type:event,button:pressed||event==='mouseReleased'?'left':'none',buttons:pressed?1:0,clickCount:1});}
 }
 async function pick(point){
  await js('window.__cadTest.view.renderReady()');
  await mouse(await callRenderer('function(point){return window.__cadTest.projectPoint(point)}',point));
 }
 try{
 const {result}=await debuggerApi.sendCommand('Runtime.evaluate',{expression:'window'});
 windowId=result.objectId;
 assert.ok(windowId,'Renderer window unavailable');
 await proof('tools-real-ui-primitives-and-unrelated-native-source',`
  await a.resetProject();await a.addShape('box');await a.mutate(d=>{d.nodes[0].transform[12]=-55;});await a.settled();window.__toolParity={};const p=window.__toolParity;p.native=a.getModel().nodes[0];
  p.wait=async(fn,message='Tool UI timeout')=>{const start=Date.now();while(!fn()){if(Date.now()-start>30000)throw Error(message+' · '+document.getElementById('extra-status')?.textContent+' · '+document.getElementById('toast')?.textContent);await new Promise(r=>setTimeout(r,20));}await a.settled();};
  p.click=selector=>{const e=document.querySelector(selector);check(e&&!e.disabled,'Missing/enabled control '+selector);e.click();};p.set=(selector,value,event)=>{const e=document.querySelector(selector);check(e,'Missing field '+selector);if(e.type==='checkbox')e.checked=!!value;else e.value=String(value);e.dispatchEvent(new Event(event??(e.tagName==='SELECT'?'change':'input'),{bubbles:true}));};
  p.near=(x,y,message,eps=1e-4)=>check(Math.abs(x-y)<eps,message+' '+x+' / '+y);p.intact=()=>check(JSON.stringify(a.getModel().nodes.find(n=>n.id===p.native.id))===JSON.stringify(p.native),'Unrelated native source changed');p.select=id=>a.select([{rootId:id,path:[]}]);p.info=id=>a.getScene().objects.find(n=>n.id===id&&!n.target.path.length);p.undo=async before=>{p.click('[data-action="undo"]');await p.wait(()=>a.serialize()===before,'Undo did not restore exact project');p.intact();};
  p.extra=async kind=>{p.click('[data-action="mesh-more"]');p.set('#extra-kind',kind);await p.wait(()=>kind==='section'?a.inspectionUI.state()?.kind==='section'&&!a.inspectionUI.state()?.busy:a.meshExtras.state()?.kind===kind&&!a.meshExtras.state()?.busy,'Open '+kind);};
  p.preview=async()=>{p.click('#extra-preview');await p.wait(()=>a.meshExtras.state()?.hasPreview&&!a.meshExtras.state()?.busy,'Extra preview');};p.apply=async()=>{p.click('#extra-apply');await p.wait(()=>!a.meshExtras.state(),'Extra Apply');};
  p.create=async(name,pos)=>{a.select([]);p.click('[data-action="mesh-tools"]');p.set('#mesh-tool-kind','create');await p.wait(()=>a.meshTools.state()?.ready&&!a.meshTools.state()?.busy);p.set('#mesh-create-name',name);for(const [k,axis]of ['x','y','z'].entries()){p.set('#mesh-create-pos-'+axis,pos[k]);p.set('#mesh-create-size-'+axis,[20,10,6][k]);}p.click('#mesh-preview');await p.wait(()=>a.meshTools.state()?.hasPreview&&!a.meshTools.state()?.busy);p.click('#mesh-apply');await p.wait(()=>!a.meshTools.state());return a.selection()[0].rootId;};
  p.mesh=await p.create('Technisches Netz',[0,0,3]);p.other=await p.create('Zweites Netz',[30,-25,3]);p.select(p.mesh);a.view.fit();a.view.setView('top');await a.view.renderReady();p.intact();p.base=a.serialize();
 `);
 const inventory=JSON.parse(fs.readFileSync(path.join(__dirname,'../docs/WERKZEUG-ABGLEICH.json'),'utf8'));assert.equal(inventory.netz.length,44);assert.equal(inventory.cad.length,46);
 await proof('tools-complete-44-netz-and-46-cad-command-inventory-remains-reachable',`
  for(const action of input)check(action==='stl-to-step'?a.functionPlugins.list().some(p=>p.manifest.functions.some(f=>f.action===action)):typeof a.actions[action]==='function','Missing preserved command '+action);p.intact();
 `,[...new Set([...inventory.netz,...inventory.cad].map(v=>v.action))]);
 await proof('tools-bundled-net-functions-open-the-shared-tools-beside-the-converter',`
  p.select(p.mesh);p.click('[data-action="functions"]');check(document.querySelectorAll('#function-list .function-card').length===12&&document.getElementById('function-stl-file'),'Preserved converter/mesh functions missing');p.click('[data-function-plugin="formnaro-mesh-tools"][data-function-id="reference-place"]');await p.wait(()=>a.meshExtras.state()?.kind==='reference');p.click('#extra-cancel');p.intact();
 `);
 await proof('tools-common-metadata-and-local-dimensions-preserve-original-source',`
  const before=a.serialize(),original=JSON.stringify(a.getModel().nodes.find(n=>n.id===p.mesh).meshSource);for(const [id,value]of [['object-name','Benanntes Netz'],['object-color','#128dba'],['object-opacity','72'],['object-notes','Technische Anlagefläche']]){p.set('#'+id,value,'change');await p.wait(()=>!a.controller.state().busy&&!a.controller.state().worker.running);}check(a.getModel().nodes.find(n=>n.id===p.mesh).metadata.notes==='Technische Anlagefläche','Mesh notes missing');check(JSON.stringify(a.getModel().nodes.find(n=>n.id===p.mesh).meshSource)===original,'Properties replaced original source');p.intact();for(let i=0;i<4;i++){p.click('[data-action="undo"]');await a.settled();}check(a.serialize()===before,'Metadata Undo mismatch');
 `);
 await proof('tools-mesh-corner-and-lift-handles-are-available',`p.select(p.mesh);check(a.getHandles().length>=4&&a.getHeightHandle()&&a.getLiftHandle(),'Mesh dimension/lift handles missing');p.intact();`);
 await js(`(async()=>{const a=window.__cadTest,p=window.__toolParity;p.select(p.mesh);p.cornerBefore=a.serialize();a.view.fit();a.view.setView('top');await a.view.renderReady();})()`);
 const corner=await js('window.__cadTest.projectPoint(window.__cadTest.getHandles().find(h=>h.kind==="corner"&&h.corner[0]===1&&h.corner[1]===1).point)');await mouse(corner);
 await proof('tools-real-mesh-corner-inline-changes-size-with-one-undo',`
  const width='button.cad-scale-dimension[data-axis="0"]',field='input.cad-scale-input[data-axis="0"]';
  await p.wait(()=>document.querySelector(width)?.checkVisibility(),'Mesh corner dimensions');p.click(width);
  await p.wait(()=>document.querySelector(field)?.checkVisibility(),'Mesh width edit');p.set(field,'24');
  document.querySelector(field).dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  await p.wait(()=>!document.querySelector(field),'Mesh width commit');await a.settled();
  p.near(p.info(p.mesh).worldBounds.size[0],24,'Mesh corner width');check(a.getModel().nodes.find(n=>n.id===p.mesh).stats===undefined,'Mesh acquired CAD stats');await p.undo(p.cornerBefore);
 `);
 await proof('tools-pending-preview-cancel-does-not-leak-a-late-result',`
  p.select(p.mesh);const before=a.serialize(),undo=a.undoDepth();await p.extra('array');p.click('#extra-preview');p.click('#extra-cancel');await a.settled();check(!a.meshExtras.state()&&!a.view.groups.preview.children.length,'Cancelled result leaked');check(a.serialize()===before&&a.undoDepth()===undo,'Pending cancellation committed');p.intact();
 `);
 await proof('tools-cad-fit-preset-maintains-mode-axes-clearance-and-preview',`
  p.select(p.native.id);
  const before=a.serialize(),depth=a.undoDepth();
  a.actions['general-fit']();
  const field=key=>document.getElementById('general-fit-'+key);
  p.set('#general-fit-kind','opening','input');
  p.set('#general-fit-axis-1',false);
  p.set('#general-fit-axis-2',true);
  p.set('#general-fit-gap','0,55');
  p.set('#general-fit-name','Test XZ');
  const preview=field('result').textContent;
  const intact=()=>{
   check(field('kind').value==='opening'&&field('gap').value==='0,55','CAD fit settings reset');
   check(field('axis-0').checked&&!field('axis-1').checked&&field('axis-2').checked,'CAD fit axes reset');
   check(field('result').textContent===preview&&!field('apply').disabled,'CAD fit preview changed');
   check(a.serialize()===before&&a.undoDepth()===depth,'Preset storage changed geometry or history');
  };
  p.click('#general-fit-save');
  await p.wait(()=>field('preset').options.length===2);
  intact();
  const id=field('preset').value;
  check(id&&field('preset').selectedOptions[0].textContent==='Test XZ','Saved preset not selected');
  p.set('#general-fit-name','Test XZ 2');
  p.click('#general-fit-save');
  await p.wait(()=>field('preset').selectedOptions[0].textContent==='Test XZ 2');
  check(field('preset').options.length===2&&field('preset').value===id,'Duplicate preset on update');
  intact();
  p.click('#general-fit-remove');
  await p.wait(()=>field('preset').options.length===1);
  intact();
  p.click('#general-fit-cancel');
 `);
 await proof('tools-fit-presets-can-be-saved-selected-and-removed',`
  p.select(p.mesh);const before=a.serialize();await p.extra('fit');p.set('#extra-gap','.35');p.set('#extra-preset-name','Technisches Druckspiel');p.click('#extra-preset-save');await p.wait(()=>document.getElementById('extra-preset').options.length===2);const id=document.getElementById('extra-preset').value;p.set('#extra-gap','.1');p.set('#extra-preset',id);p.near(Number(document.getElementById('extra-gap').value.replace(',','.')),.35,'Saved clearance');p.click('#extra-preset-remove');await p.wait(()=>document.getElementById('extra-preset').options.length===1);p.click('#extra-cancel');check(a.serialize()===before,'Preset storage changed geometry');
 `);
 for(const kind of ['line','grid','circle'])await proof('tools-'+kind+'-pattern-preview-cancel-apply-one-undo',`
  p.select(p.mesh);const before=a.serialize(),count=a.getModel().nodes.length,undo=a.undoDepth(),source=JSON.stringify(a.getModel().nodes.find(n=>n.id===p.mesh).meshSource);await p.extra('array');p.set('#extra-pattern',input);p.set('#extra-count','4');await p.preview();check(a.serialize()===before&&a.undoDepth()===undo,'Pattern preview committed');p.click('#extra-cancel');check(a.serialize()===before,'Pattern cancel committed');await p.extra('array');p.set('#extra-pattern',input);p.set('#extra-count','4');await p.preview();await p.apply();check(a.getModel().nodes.length===count+3&&a.undoDepth()===undo+1,'Pattern not one operation');check(a.getModel().nodes.filter(n=>n.kind==='mesh').every(n=>n.meshSource),'Pattern source missing');check(JSON.stringify(a.getModel().nodes.find(n=>n.id===p.mesh).meshSource)===source,'Pattern changed source');await p.undo(before);
 `,kind);
 await proof('tools-fit-preview-cancel-keeps-exact-sources',`
  p.select(p.mesh);const before=a.serialize();await p.extra('fit');p.set('#extra-gap','0.2');await p.preview();check(a.serialize()===before,'Fit preview committed');p.click('#extra-cancel');check(a.serialize()===before,'Fit cancel committed');
 `);
 await proof('tools-fit-applies-per-side-clearance-and-undo',`
  const before=a.serialize(),size=p.info(p.mesh).worldBounds.size;await p.extra('fit');p.set('#extra-gap','0.2');await p.preview();await p.apply();p.near(p.info(p.mesh).worldBounds.size[0],size[0]-.4,'Fit X gap');p.near(p.info(p.mesh).worldBounds.size[1],size[1]-.4,'Fit Y gap');await p.undo(before);
 `);
 await proof('tools-fit-counterpart-is-a-separate-retained-hole',`
  p.select(p.mesh);const before=a.serialize(),count=a.getModel().nodes.length;await p.extra('fit');p.set('#extra-fit-copy',true);await p.preview();await p.apply();const out=a.getModel().nodes.at(-1);check(a.getModel().nodes.length===count+1&&out.meshRole==='hole'&&out.meshSource,'Fit counterpart/source missing');await p.undo(before);
 `);
 await proof('tools-ruler-origin-and-distance-use-common-history-and-storage',`
  p.select(p.mesh);const before=a.serialize();await p.extra('ruler');p.set('#extra-origin-0','-15');p.set('#extra-origin-1','-8');p.set('#extra-ruler-distance-0','20');p.set('#extra-ruler-distance-1','10');p.set('#extra-ruler-distance-2','0');p.set('#extra-ruler-move',true);await p.preview();await p.apply();check(a.getModel().ruler.origin[0]===-15,'Ruler origin missing');p.near(p.info(p.mesh).worldBounds.min[0],5,'Ruler X distance');p.near(p.info(p.mesh).worldBounds.min[1],2,'Ruler Y distance');await p.undo(before);
 `);
 await js(`(async()=>{const a=window.__cadTest,p=window.__toolParity;p.select(p.mesh);p.measureBefore=a.serialize();await p.extra('measure');a.view.fit();a.view.setView('top');})()`);await pick([-55,0,20]);await js('(async()=>{const a=window.__cadTest,p=window.__toolParity;await p.wait(()=>a.meshExtras.state()?.points.length===1&&!a.meshExtras.state()?.busy);})()');await pick([0,0,6]);
 await proof('tools-real-cad-to-mesh-point-measurement-and-distance-preview',`
  await p.wait(()=>a.meshExtras.state()?.points.length===2,'Two shared measurement hits');check(a.meshExtras.state().points.some(h=>h.objectId===p.mesh)&&a.meshExtras.state().points.some(h=>h.objectId===p.native.id),'Shared point picks missed physical types');const distance=Number(document.getElementById('extra-distance').value.replace(',','.'));p.set('#extra-distance',distance+5);await p.preview();check(a.serialize()===p.measureBefore,'Point-distance preview committed');await p.apply();p.intact();await p.undo(p.measureBefore);
 `);
 await js(`(async()=>{const a=window.__cadTest,p=window.__toolParity;p.select(p.mesh);p.floorBefore=a.serialize();await p.extra('floor');a.view.fit();a.view.setView('top');})()`);await pick([0,0,6]);
 await proof('tools-lay-on-face-uses-real-mesh-hit-and-preserves-source',`
  await p.wait(()=>a.meshExtras.state()?.hasPreview&&!a.meshExtras.state()?.busy,'Mesh floor preview');check(a.serialize()===p.floorBefore,'Floor preview committed');await p.apply();p.near(p.info(p.mesh).worldBounds.min[2],0,'Floor height');check(JSON.stringify(a.getModel().nodes.find(n=>n.id===p.mesh).meshSource)===JSON.stringify(JSON.parse(p.floorBefore).nodes.find(n=>n.id===p.mesh).meshSource),'Floor source changed');await p.undo(p.floorBefore);
 `);
 await js(`(async()=>{const a=window.__cadTest,p=window.__toolParity;p.select(p.mesh);p.refBefore=a.serialize();await p.extra('reference');p.set('#extra-offset-0','1');p.set('#extra-offset-1','2');p.set('#extra-offset-2','3');a.view.fit();a.view.setView('top');})()`);await pick([-55,0,20]);
 await proof('tools-reference-placement-to-native-face-has-numerical-uvn-offset',`
  await p.wait(()=>a.meshExtras.state()?.hasPreview&&!a.meshExtras.state()?.busy,'Reference placement preview');const hit=a.meshExtras.state().hit;await p.apply();const c=p.info(p.mesh).worldBounds.center;p.near(c[0],hit.point[0]+1,'Reference U');p.near(c[1],hit.point[1]+2,'Reference V');p.near(c[2],hit.point[2]+3,'Reference N');await p.undo(p.refBefore);
 `);
 await js(`(async()=>{const a=window.__cadTest,p=window.__toolParity;p.select(p.mesh);p.magnetBefore=a.serialize();document.getElementById('magnet-mode').click();a.view.fit();a.view.setView('top');await a.view.renderReady();})()`);
 const drag=await js('({from:window.__cadTest.projectPoint([0,0,6]),to:window.__cadTest.projectPoint([-55,0,20])})');await mouse(drag.from,'down');for(let i=1;i<=6;i++)await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x:Math.round(drag.from.x+(drag.to.x-drag.from.x)*i/6),y:Math.round(drag.from.y+(drag.to.y-drag.from.y)*i/6),button:'left',buttons:1});await mouse(drag.to,'up');
 await proof('tools-mesh-magnet-drag-is-one-shared-undo',`
  await p.wait(()=>!a.meshExtras.state(),'Magnet release');p.near(p.info(p.mesh).worldBounds.min[2],20,'Magnet bottom on CAD face');p.intact();await p.undo(p.magnetBefore);
 `);
 await proof('tools-inspector-shows-sampled-limit-and-preserves-project',`
  p.select(p.mesh);const before=a.serialize(),undo=a.undoDepth();await p.extra('inspect');p.click('#extra-preview');await p.wait(()=>!!a.meshExtras.state()?.result&&!a.meshExtras.state()?.busy,'Mesh inspection');check(document.getElementById('extra-result').textContent.includes('Stichprobe'),'Sampled analysis label missing');check(a.serialize()===before&&a.undoDepth()===undo,'Inspection changed project');p.click('#extra-cancel');p.intact();
 `);
 await proof('tools-mixed-section-is-view-only-and-persists-as-workspace3',`
  a.select([]);p.sectionBefore=a.serialize();await p.extra('section');p.set('#section-offset','3');p.click('#section-apply');await p.wait(()=>a.inspectionUI.sectionState()&&!a.inspectionUI.state()?.busy,'Mixed section');check(a.serialize()===p.sectionBefore,'Section changed geometry');check(a.inspectionUI.sectionState().results.some(r=>r.objectId===p.mesh)&&a.inspectionUI.sectionState().results.some(r=>r.objectId===p.native.id),'Mixed section omitted geometry type');check(a.workspace().version===3&&a.workspace().section,'Section view state missing');await a.save();p.savedSection=JSON.stringify(a.workspace().section);
 `);
 const sectionSaved=JSON.parse(fs.readFileSync(files.save));assert.equal(sectionSaved.workspace.version,3);checks.push('tools-physical-section-file-contains-versioned-shared-view');
 await proof('tools-section-save-open-rebuilds-caps-without-changing-sources',`
  await a.resetProject();await a.openProject();await a.settled();const saved=JSON.parse(p.savedSection),restored=a.workspace().section;check(restored.offset===saved.offset&&restored.side===saved.side&&JSON.stringify(restored.normal)===JSON.stringify(saved.normal)&&JSON.stringify(restored.ids)===JSON.stringify(saved.ids),'Section view not restored');check(a.meshExtras.sectionState().results.some(r=>r.objectId===p.mesh&&r.capDisplay.triangles.length),'Mesh cut cap not restored');p.intact();await p.extra('section');p.click('#section-off');check(!a.meshExtras.sectionState()&&!a.inspectionUI.sectionState()&&!a.view.groups.section.children.length,'Section did not turn off');
 `);
 await proof('tools-text-original-font-contours-preview-apply-and-edit',`
  a.select([]);const before=a.serialize(),ids=new Set(a.getModel().nodes.map(n=>n.id));await p.extra('text');p.set('#extra-text','O8');p.set('#extra-height','3');await p.preview();check(a.serialize()===before,'Text preview committed');await p.apply();p.text=a.getModel().nodes.find(n=>!ids.has(n.id)).id;check(a.getModel().nodes.find(n=>n.id===p.text).meshSource.node.text==='O8','Text source not retained');p.select(p.text);await p.extra('text');p.set('#extra-font','bold');p.set('#extra-height','5');await p.preview();await p.apply();p.near(p.info(p.text).worldBounds.size[2],5,'Text height edit');check(a.getModel().nodes.find(n=>n.id===p.text).meshSource.node.font==='bold','Font edit missing');p.intact();
 `);
 await proof('tools-text-source-editor-rebuilds-font-and-retains-notes',`
  p.select(p.text);const before=a.serialize();p.click('[data-action="mesh-tools"]');p.set('#mesh-tool-kind','sources');await p.wait(()=>a.meshTools.state()?.ready&&!a.meshTools.state()?.busy);p.set('#mesh-source-font','regular');p.set('#mesh-source-notes','Originalschriftquelle');p.click('#mesh-preview');await p.wait(()=>a.meshTools.state()?.hasPreview&&!a.meshTools.state()?.busy);check(a.serialize()===before,'Source font preview committed');p.click('#mesh-apply');await p.wait(()=>!a.meshTools.state());const n=a.getModel().nodes.find(n=>n.id===p.text);check(n.meshSource.node.font==='regular'&&n.metadata.notes==='Originalschriftquelle','Text source properties not rebuilt');await p.undo(before);
 `);
 await proof('tools-graphical-net-sketch-preview-with-formulas-and-edit',`
  a.select([]);const ids=new Set(a.getModel().nodes.map(n=>n.id));p.click('[data-action="mesh-more"]');p.set('#extra-kind','sketch');await p.wait(()=>document.getElementById('modal').open&&!!document.getElementById('sketch-kind'),'Graphical mesh sketch');p.set('[data-sketch-dimension="height"]','9');p.click('#sketch-preview');await p.wait(()=>a.sketchUI.state()?.preview&&!a.sketchUI.state()?.running,'Mesh sketch preview');p.click('#sketch-apply');await p.wait(()=>!document.getElementById('modal').open,'Mesh sketch Apply');p.sketch=a.getModel().nodes.find(n=>!ids.has(n.id)).id;check(a.getModel().nodes.find(n=>n.id===p.sketch).kind==='mesh','Sketch became CAD');p.near(p.info(p.sketch).worldBounds.size[2],9,'Mesh sketch height');p.select(p.sketch);p.click('[data-action="edit-sketch"]');p.set('[data-sketch-dimension="height"]','12');p.click('#sketch-preview');await p.wait(()=>a.sketchUI.state()?.preview&&!a.sketchUI.state()?.running);p.click('#sketch-apply');await p.wait(()=>!document.getElementById('modal').open);p.near(p.info(p.sketch).worldBounds.size[2],12,'Graphical mesh sketch edit');p.intact();
 `);
 await proof('tools-svg-normal-import-choice-retains-original-outline',`
  const svg='<svg xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" d="M0 0H10V10H0Z M3 3H7V7H3Z"/></svg>',transfer=new DataTransfer();transfer.items.add(new File([svg],'Technische-SVG.svg',{type:'image/svg+xml'}));const input=document.getElementById('import-file');input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));await p.wait(()=>document.getElementById('modal').open&&!!document.getElementById('import-kind'));p.set('#import-kind','mesh');p.set('#import-height','2');const ids=new Set(a.getModel().nodes.map(n=>n.id));p.click('#import-confirm');await p.wait(()=>!document.getElementById('modal').open&&a.getModel().nodes.some(n=>!ids.has(n.id)),'SVG mesh import');p.svg=a.getModel().nodes.find(n=>!ids.has(n.id)).id;const n=a.getModel().nodes.find(n=>n.id===p.svg);check(n.kind==='mesh'&&n.meshSource.node.outlineSource.svg===svg,'SVG original missing');p.near((await a.controller.inspectMeshSolid(n)).volume,168,'SVG hole volume',.02);p.intact();
 `);
 await proof('tools-normal-form-plugin-import-and-explicit-mesh-creation',`
  const manifest={format:'OfflineCAD-Plugin',version:1,id:'mesh-parity-fixture',name:'Technische Netzvorlage',shapes:[{id:'spacer',name:'Netzabstandshalter',nodes:[{type:'tube',size:[16,16,8],params:{wall:2}}]}]},file=a.ui.settings.file,transfer=new DataTransfer();transfer.items.add(new File([JSON.stringify(manifest)],'Netzvorlage.ocplugin',{type:'application/json'}));file.files=transfer.files;file.dispatchEvent(new Event('change',{bubbles:true}));await p.wait(()=>!!a.storage.getItem('offlinecad-plugins-v1')?.includes('mesh-parity-fixture'),'Plugin import');document.getElementById('modal').close();a.select([]);const ids=new Set(a.getModel().nodes.map(n=>n.id));await p.extra('plugin');await p.preview();await p.apply();const out=a.getModel().nodes.find(n=>!ids.has(n.id));check(out.kind==='mesh'&&out.meshSource,'Plugin did not create mesh source');p.intact();
 `);
 await proof('tools-union-and-source-colors-are-available-in-common-properties',`
  a.select([{rootId:p.mesh,path:[]},{rootId:p.other,path:[]}]);p.click('[data-action="mesh-tools"]');p.set('#mesh-tool-kind','union');await p.wait(()=>a.meshTools.state()?.ready&&!a.meshTools.state()?.busy);p.click('#mesh-preview');await p.wait(()=>a.meshTools.state()?.hasPreview&&!a.meshTools.state()?.busy);p.click('#mesh-apply');await p.wait(()=>!a.meshTools.state());p.group=a.selection()[0].rootId;p.click('#object-multicolor');await p.wait(()=>a.getModel().nodes.find(n=>n.id===p.group)?.meshSource?.appearance?.multicolor);check(a.view.groups.bodies.children.filter(n=>n.userData.rootId===p.group).length>=2,'Retained source colors not rendered');p.intact();
 `);
 await proof('tools-source-properties-color-opacity-notes-preserve-other-originals',`
  p.select(p.group);p.click('[data-action="mesh-tools"]');p.set('#mesh-tool-kind','sources');await p.wait(()=>a.meshTools.state()?.ready&&!a.meshTools.state()?.busy);const before=a.getModel().nodes.find(n=>n.id===p.group),other=JSON.stringify(before.meshSource.sources[1]);p.set('#mesh-source-color','#22aa55');p.set('#mesh-source-opacity','55');p.set('#mesh-source-notes','Erhaltene technische Netzquelle');p.click('#mesh-preview');await p.wait(()=>a.meshTools.state()?.hasPreview&&!a.meshTools.state()?.busy);p.click('#mesh-apply');await p.wait(()=>!a.meshTools.state());const after=a.getModel().nodes.find(n=>n.id===p.group);check(after.meshSource.sources[0].color==='#22aa55'&&after.meshSource.sources[0].opacity===.55&&after.meshSource.sources[0].metadata.notes==='Erhaltene technische Netzquelle','Source properties missing');check(JSON.stringify(after.meshSource.sources[1])===other,'Unrelated source changed');p.intact();
 `);
 await proof('tools-bounded-repair-preview-retains-damaged-original-and-one-undo',`
  const source=structuredClone(a.getModel().nodes.find(n=>n.id===p.group).meshSource.sources[0]);source.id='damaged-parity';source.name='Duplikatfehler';source.mesh.triangles.push(...source.mesh.triangles.slice(0,3));delete source.meshSource;await a.mutate(d=>d.nodes.push(source));p.select(source.id);p.repairBefore=a.serialize();await p.extra('repair');await p.preview();check(a.serialize()===p.repairBefore,'Repair preview committed');await p.apply();const out=a.getModel().nodes.find(n=>n.id===source.id);check(out.meshSource.version===3&&out.meshSource.sources[0].mesh.triangles.length===source.mesh.triangles.length,'Repair lost damaged original');check((await a.controller.inspectMeshSolid(out)).ok,'Repaired body invalid');p.intact();
 `);
 await proof('tools-shared-template-library-keeps-the-old-cad-namespace',`
  p.select(p.native.id);p.click('[data-action="library"]');p.click('#library-save');await p.wait(()=>!!document.getElementById('template-name'),'Library materialization');p.set('#template-name','Bisherige CAD-Vorlage');p.click('#template-save');await p.wait(()=>a.storage.getItem('offlinecad-library-cad-v7')?.includes('Bisherige CAD-Vorlage'),'CAD template save');p.oldCadLibrary=a.storage.getItem('offlinecad-library-cad-v7');document.getElementById('modal').close();p.select(p.group);p.click('[data-action="library"]');p.click('#library-save');await p.wait(()=>!!document.getElementById('template-name'),'Library materialization');p.set('#template-name','Technische Netzvorlage');p.click('#template-save');await p.wait(()=>a.storage.getItem('offlinecad-library-common-v8')?.includes('Technische Netzvorlage'),'Common mesh template save');check(a.storage.getItem('offlinecad-library-cad-v7')===p.oldCadLibrary,'Old CAD library overwritten');const library=JSON.parse(a.ui.library.persistence.exportLibrary()),entry=library.items.find(i=>i.name==='Technische Netzvorlage');check(library.version===8&&entry.project.nodes.length===1&&entry.project.nodes[0].kind==='mesh'&&!entry.project.migrationSource,'Mixed template contains unrelated geometry');document.getElementById('modal').close();p.intact();
 `);
 await proof('tools-normal-net-template-insertion-preserves-sources-and-undo',`
  const before=a.serialize(),count=a.getModel().nodes.length;p.click('[data-action="library"]');const row=[...document.querySelectorAll('.library-row')].find(row=>row.querySelector('span')?.textContent==='Technische Netzvorlage');check(row,'Mixed template row missing');row.querySelector('button').click();await p.wait(()=>!document.getElementById('modal').open&&a.getModel().nodes.length===count+1,'Mesh template insertion');const copy=a.getModel().nodes.at(-1);check(copy.kind==='mesh'&&copy.id!==p.group&&copy.meshSource.appearance.multicolor,'Inserted mesh template source/colors missing');await p.undo(before);check(a.storage.getItem('offlinecad-library-cad-v7')===p.oldCadLibrary,'Template insert changed old library');
 `);
 await proof('tools-preview-is-discarded-on-an-intermediate-revision',`
  p.select(p.group);await p.extra('fit');await p.preview();await a.mutate(d=>{d.name='Eigenschaften und Werkzeuge';});check(!a.meshExtras.state(),'Stale extra preview session survived');check(!a.view.groups.preview.children.length,'Stale preview geometry survived');p.intact();
 `);
 await proof('tools-inherited-lock-rejects-remaining-mesh-edit-tools',`
  p.select(p.group);await a.mutate(d=>{d.nodes.find(n=>n.id===p.group).locked=true;});const before=a.serialize(),undo=a.undoDepth();p.click('[data-action="mesh-more"]');p.set('#extra-kind','fit');await p.wait(()=>!a.meshExtras.state(),'Locked edit tool');check(a.serialize()===before&&a.undoDepth()===undo,'Locked fit changed project');p.click('[data-action="undo"]');await a.settled();p.intact();
 `);
 for(const format of ['svg','3mf','glb','obj']){
 await proof('tools-normal-physical-'+format+'-export-preserves-confirmed-state',`
  a.select([]);const before=a.serialize(),undo=a.undoDepth();p.click('[data-action="export"]');p.set('#export-format',input);p.click('#export-confirm');await p.wait(()=>!document.getElementById('modal').open,input+' export');check(a.serialize()===before&&a.undoDepth()===undo,input+' export changed state');p.intact();
 `,format);
 const extension=format==='obj'?'zip':format,file=path.join(directory,'exports','Eigenschaften und Werkzeuge.'+extension);assert.ok(fs.statSync(file).size>100);if(format==='svg'){const svg=fs.readFileSync(file,'utf8');assert.match(svg,/viewBox=/);assert.match(svg,/mm/);}checks.push('tools-'+format+'-export-file-exists');
 }
 await proof('tools-final-normal-save-and-open-retain-all-new-sources',`
  await a.save();p.final=a.serialize();const beforeSources=a.getModel().nodes.filter(n=>n.kind==='mesh').map(n=>JSON.stringify(n.meshSource));await a.resetProject();await a.openProject();await a.settled();check(a.serialize()===p.final,'Final project roundtrip changed original data');check(JSON.stringify(a.getModel().nodes.filter(n=>n.kind==='mesh').map(n=>JSON.stringify(n.meshSource)))===JSON.stringify(beforeSources),'Retained sources lost');p.intact();
 `);
 const saved=JSON.parse(fs.readFileSync(files.save));assert.ok(saved.nodes.some(n=>n.meshSource?.version===3));assert.ok(saved.nodes.some(n=>n.meshSource?.node.text==='O8'));checks.push('tools-physical-project-has-text-svg-sketch-and-repair-sources');
 await js('window.__cadTest.view.fit()');await js('window.__cadTest.view.renderReady()');const screenshot=path.join(directory,'tool-parity.png');fs.writeFileSync(screenshot,(await win.webContents.capturePage()).toPNG());return {ok:true,checks,projectFile:files.save,screenshot};
 }finally{
  if(windowId)await debuggerApi.sendCommand('Runtime.releaseObject',{objectId:windowId}).catch(()=>{});
  if(!attached&&debuggerApi.isAttached())debuggerApi.detach();
 }
}
function verificationDialogs(directory){return require('./mixed-project-verification.cjs').verificationDialogs(directory);}
module.exports={verifyToolParity,verificationDialogs};

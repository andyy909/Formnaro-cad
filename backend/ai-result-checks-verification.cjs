// Explicit verification mode only; Electron supplies an isolated synthetic profile.
const { jsLiteral } = require('./js-literal.cjs');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {radialClearanceFixture}=require('./radial-clearance-fixture.cjs');
async function verifyDirectEditing(win,{directory}){
 const js=code=>win.webContents.executeJavaScript(code),checks=[];
 const before=await js('window.__cadTest.serialize()'),undo=await js('window.__cadTest.undoDepth()');
 const settings=await js('window.offlinecadDesktop.getAISettings()');
 await js('(async()=>{const d=window.offlinecadDesktop;await d.saveAISettings({config:{...await d.getAISettings(),bridgeEnabled:true}})})()');
 try{
  const descriptor=JSON.parse(fs.readFileSync(path.join(require('electron').app.getPath('userData'),'ai-bridge.json'),'utf8'));
  const request=async(method,body)=>{
   const response=await fetch(descriptor.url+'/v1/'+method,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+descriptor.token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
   const result=await response.json();
   if(!response.ok)throw Object.assign(Error(result.error),{code:result.code});
   return result;
  };
  const ctx=await request('context',{profile:'compact'}),{revision}=await request('scene');
  assert(ctx.executeSchema&&ctx.executeResultSchema&&!ctx.executeSchema.properties.patchPreviewId);

  if(process.env.FORMNARO_VERIFY_PURCHASE_ONLY==='1'){
   assert.equal(Object.keys(ctx.catalogApi).length,8);
   const item='FHA-25C-100-H-C1024';
   const found=await request('catalog_search',{category:'actuator',minBore:32,ratio:100});
   assert.equal(found.items.length,1);
   assert.equal((await request('catalog_info',{id:item})).massG,4300);
   checks.push('Catalog API search and data sheet');
   const all=await request('catalog_search',{limit:20});
   assert(all.total>19000&&all.items.length===20&&all.nextOffset===20);
   const gears=await request('catalog_search',{section:'robot',minBore:32,category:'gear'});
   const chosen=gears.items.find(i=>i.id==='sp-f68bcb6bd58f4bfe');
   assert(chosen&&chosen.geometry.clearanceMm===32);
   await request('catalog_favorite',{id:chosen.id,favorite:true});
   assert((await request('catalog_search',{section:'favorites'})).items.some(i=>i.id===chosen.id));
   checks.push('Two indexed libraries, native clearance filter, pages and favorite');

   const add=await request('catalog_insert',{id:item,revision,pos:[0,0,0],as:'drive'});
   assert(add.applied);
   const target=await js('window.__cadTest.getModel().nodes[0].id');
   const swapped=await request('catalog_replace',{id:'FHA-25C-50-H-C1024',revision:add.revision,target});
   assert(swapped.applied);
   await assert.rejects(request('catalog_replace',{id:item,revision:add.revision,target}),{code:'STALE_REVISION'});
   await assert.rejects(request('catalog_insert',{id:item,revision:swapped.revision,pos:[0,0,0]}));
   assert.equal((await request('scene')).revision,swapped.revision);
   const mounted=await request('catalog_mount',{id:'RU42',revision:swapped.revision,parentId:await js('window.__cadTest.getModel().nodes.at(-1).id')});
   assert(mounted.applied);
   checks.push('Direct insertion, replacement, stale rejection, interference rejection and mounting');
   await js("(async()=>{const a=window.__cadTest;await a.resetProject();a.workbenchUI.setMode('normal');a.ui.openLibrary();document.getElementById('library-purchases').click();await a.settled()})()");
   assert.equal(await js("document.querySelectorAll('#pc-list button[data-part]').length"),40);
   await js("document.querySelectorAll('#pc-list button')[1].click()");
   await new Promise(resolve=>setTimeout(resolve,300));
   fs.writeFileSync(path.join(directory,'Katalog.png'),(await win.webContents.capturePage()).toPNG());
   await js("document.getElementById('pc-insert').click()");
   for(let i=0;i<200&&await js("document.getElementById('modal').open");i++)await new Promise(r=>setTimeout(r,50));
   assert.equal(await js('window.__cadTest.getModel().nodes.length'),3);
   await js('window.__cadTest.controller.undo();void 0');
   assert.equal(await js('window.__cadTest.getModel().nodes.length'),0);
   checks.push('Actual library dialog, dimensional insertion and single Undo');
   await js("(()=>{const a=window.__cadTest;a.ui.openLibrary();document.getElementById('library-purchases').click();document.querySelector('[data-section=robot]').click();document.querySelector('[data-part=sp-f68bcb6bd58f4bfe]').click()})()");
   await new Promise(r=>setTimeout(r,500));
   assert(await js("document.querySelector('.pc-report')?.textContent.includes('32 mm') && document.getElementById('pc-fav').getAttribute('aria-pressed')==='true'"));
   fs.writeFileSync(path.join(directory,'Roboterteile.png'),(await win.webContents.capturePage()).toPNG());
   await js("document.querySelector('[data-section=favorites]').click();document.getElementById('pc-fav').click()");
   assert.equal((await request('catalog_search',{section:'favorites'})).total,0);
   await js("document.getElementById('modal').close()");
   checks.push('Visible robot inspection panel and favorites shared with API');
   const fixture=fs.readFileSync(path.join(directory,'fixture.step'));
   assert(fixture.length<100000);
   await js(`(()=>{
     window.__cadTest.ui.openLibrary();
     document.getElementById('library-purchases').click();
     document.querySelector('[data-part="RU42"]').click();
     const transfer=new DataTransfer();
     transfer.items.add(new File([new Uint8Array(${jsLiteral([...fixture])})],'fixture.step'));
     document.getElementById('pc-drop').dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:transfer}));
   })()`);
   for(let i=0;i<200&&await js("document.getElementById('pc-step').disabled");i++)await new Promise(r=>setTimeout(r,50));
   assert.equal(await js("document.getElementById('pc-step').disabled"),false);
   await js("document.getElementById('pc-step').click()");
   for(let i=0;i<200&&await js("document.getElementById('modal').open");i++)await new Promise(r=>setTimeout(r,50));
   assert(await js("window.__cadTest.getModel().nodes.length===1 && window.__cadTest.getModel().nodes[0].metadata.notes.includes('nicht verifiziert')"));
   await js('window.__cadTest.controller.undo();void 0');
   assert.equal(await js('window.__cadTest.getModel().nodes.length'),0);
   checks.push('Synthetic STEP drag and drop, insertion and Undo');
   assert.equal((await request('catalog_info',{id:'RU42'})).original,false);
   const rev=(await request('scene')).revision;
   const step=await request('catalog_insert_step',{id:'RU42',pos:[0,0,0],revision:rev});
   assert(step.applied);
   await assert.rejects(request('catalog_insert_step',{id:'RU42',pos:[0,0,0],revision:rev}),{code:'STALE_REVISION'});
   await js('window.__cadTest.controller.undo();void 0');
   checks.push('Local STEP via automation, stale refusal and Undo');
   if(process.env.FORMNARO_VERIFY_PURCHASE_NETWORK==='1'){
     const sample='sp-be90dbd77a5c6cd4';
     const imported=await request('catalog_acquire',{id:sample,action:'download'});
     assert(imported.libraryMatch&&imported.original===false&&imported.inspection?.solids===1);
     const placed=await request('catalog_insert_step',{id:sample,revision:(await request('scene')).revision,pos:[0,0,50]});
     assert(placed.applied);
     await js('window.__cadTest.controller.undo();void 0');
     const fc=await request('catalog_acquire',{id:'fc-6445cc0b95f64695',action:'download'});
     assert(fc.libraryMatch&&fc.inspection?.solids===1);
     const motor=await request('catalog_acquire',{id:'mosrac-u7623',action:'download'});
     assert(motor.original&&motor.inspection?.clearanceMm===40);
     const downloads=await request('catalog_search',{section:'local'});
     assert(downloads.total>=4);
     checks.push('Live STEP.parts, FreeCAD and Mosrac downloads, geometry check, placement and Undo');
     const id='Pololu-4745';
     await js("(()=>{const a=window.__cadTest;a.ui.openLibrary();document.getElementById('library-purchases').click();const btn=document.querySelector('[data-part=Pololu-4745]');btn.click();})()");
     await new Promise(r=>setTimeout(r,400));
     await js("document.querySelector('[data-part=Pololu-4745]').scrollIntoView({block:'nearest'})");
     assert(await js("document.getElementById('pc-insert').disabled&&!document.getElementById('pc-download').hidden"));
     await new Promise(r=>setTimeout(r,200));
     fs.writeFileSync(path.join(directory,'Download.png'),(await win.webContents.capturePage()).toPNG());
     await js("document.getElementById('pc-download').click()");
     for(let i=0;i<850&&await js("document.getElementById('pc-step').disabled");i++)await new Promise(r=>setTimeout(r,50));
     assert.equal(await js("document.getElementById('pc-step').disabled"),false,await js("document.getElementById('pc-file-state').textContent"));
     await js("document.getElementById('modal').close()");
     const downloaded=await request('catalog_acquire',{id,action:'download'});
     assert(downloaded.original&&downloaded.localBytes===3035100);
     assert((await request('catalog_info',{id})).original);
     await js("(()=>{const a=window.__cadTest;a.ui.openLibrary();document.getElementById('library-purchases').click();document.querySelector('[data-part=Pololu-4745]').click()})()");
     for(let i=0;i<200&&await js("document.getElementById('pc-step').disabled");i++)await new Promise(r=>setTimeout(r,50));
     await js("document.querySelector('[data-part=Pololu-4745]').scrollIntoView({block:'nearest'})");
     await new Promise(r=>setTimeout(r,150));
     assert(await js("document.querySelector('.pc-hero').src.startsWith('data:image/webp') && document.querySelector('.pc-hero').naturalWidth===128 && document.querySelector('#pc-details small').textContent.includes('STEP-Ansicht')"));
     await new Promise(r=>setTimeout(r,350));
     fs.writeFileSync(path.join(directory,'Hersteller.png'),(await win.webContents.capturePage()).toPNG());
     await js("document.getElementById('pc-step').click()");
     for(let i=0;i<400&&await js("document.getElementById('modal').open");i++)await new Promise(r=>setTimeout(r,50));
     assert(await js("window.__cadTest.getModel().nodes[0]?.metadata.notes.includes('Hersteller-STEP')"));
     await js("(()=>{const a=window.__cadTest;a.ui.openLibrary();document.getElementById('library-purchases').click();document.querySelector('[data-part=Pololu-4745]').click()})()");
     for(let i=0;i<100&&await js("document.getElementById('pc-forget').disabled");i++)await new Promise(r=>setTimeout(r,50));
     await js("document.getElementById('pc-forget').click()");
     for(let i=0;i<100&&!await js("document.getElementById('pc-forget').disabled");i++)await new Promise(r=>setTimeout(r,50));
     assert.equal((await request('catalog_info',{id})).localBytes,0);
     assert.equal(await js("window.__cadTest.getModel().nodes.length"),1);
     await js("document.getElementById('modal').close();window.__cadTest.controller.undo();void 0");
     assert.equal(await js("window.__cadTest.getModel().nodes.length"),0);
     checks.push('Pinned Pololu manufacturer ZIP, actual STEP thumbnail, placement, local removal and Undo');
   }
   const model=JSON.parse(fs.readFileSync(path.join(directory,'Musterachse.ocad'),'utf8'));
   await js("(async()=>{const a=window.__cadTest;await a.controller.open("+jsLiteral(model)+");await a.settled();a.view.fit();await a.view.renderReady()})()");
   assert.equal(await js('window.__cadTest.getModel().nodes.length'),44);
   await new Promise(res=>setTimeout(res,450));
   fs.writeFileSync(path.join(directory,'Musterachse.png'),(await win.webContents.capturePage()).toPNG());
   checks.push('Standalone example reopened with 44 bodies');
   return {ok:true,checks,cloudRequests:0};
  }
  const edit={revision,commands:[{op:'create',type:'box',size:[10,11,12],as:'probe'}]};
  const guide=await request('ui',{action:'guide',revision,steps:[{action:'point',target:'menu:cad',text:'CAD-Werkzeuge'},{action:'point',target:'tool:sketch',text:'Skizze'}]});
  await assert.rejects(request('execute',edit),{code:'BUSY'});
  let visible=false,status;
  for(let n=0;n<400;n++){
   visible ||= await js("!!document.querySelector('#program-assistant-overlay:not([hidden]) #program-assistant-pointer')");
   status=await request('ui',{action:'status',jobId:guide.jobId});
   if(status.state!=='running')break;
   await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.equal(status.state,'completed',status.error);assert(visible);
  checks.push('Visible guide blocks a competing direct edit');
  await assert.rejects(request('execute',{...edit,checks:[{kind:'volume',target:'$probe',expected:1,tolerance:0.01}]}),{code:'AI_RESULT_MISMATCH'});
  assert.equal(await js('window.__cadTest.serialize()'),before);
  checks.push('Failed native check leaves the original intact');
  const {jobId}=await request('execute/start',{...edit,checks:[{kind:'volume',target:'$probe',expected:1320,tolerance:0.01}]});
  let receipt;
  for(let n=0;n<400;n++){
   receipt=await request('execute/result',{jobId});
   if(!['queued','running'].includes(receipt.state))break;
   await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.equal(receipt.applied,true,JSON.stringify(receipt.error));
  assert.equal(receipt.refresh.status,'completed');assert.equal(receipt.sceneOmitted,true);
  assert.equal((await request('scene')).revision,receipt.revision);
  await assert.rejects(request('execute',edit),{code:'STALE_REVISION'});
  assert.equal(await js('window.__cadTest.undoDepth()'),undo+1);
  await js('window.__cadTest.controller.undo();void 0');
  assert.equal(await js('window.__cadTest.serialize()'),before);
  checks.push('Asynchronous local editing, checked volume, stale revision, one Undo');
  return {ok:true,checks,cloudRequests:0};
 }finally{
  await js('(async()=>{const d=window.offlinecadDesktop;await d.saveAISettings({config:{...await d.getAISettings(),bridgeEnabled:'+Boolean(settings.bridgeEnabled)+'}})})()');
 }
}

async function verifyLargeAssembly(win) {
 const run = body => win.webContents.executeJavaScript(
  '(async()=>{const a=window.__cadTest;'+body+'})()');
 const checks=[];
 const host=await run('return window.offlinecadDesktop.cadMemoryStatus()');
 assert(host.totalBytes>0 && host.freeBytes>=0 && host.rendererWorkingSetBytes>0);
 checks.push('Host and renderer memory reported separately from the native reservation');
 await run("await a.resetProject();await a.execute({kind:'create',recipe:{type:'box',size:[8,8,4]},options:{id:'seed'}});await a.settled();");
 const state=await run(`await a.mutate(d=>{
  const seed=d.nodes[0];
  for(let i=1;i<2000;i++){
   const n=structuredClone(seed);
   n.id='copy'+i;n.name='Teil '+i;
   n.transform[12]+=12*(i%50);n.transform[13]+=12*Math.floor(i/50);
   d.nodes.push(n);
  }
 },'2000 Teile');
 await a.settled();
 const page=await a.access.dispatch('scene',{rootsOnly:true,limit:100});
 return {size:a.getModel().nodes.length,revision:a.controller.revision(),depth:a.undoDepth(),
  page:page.scope.page,cache:a.controller.state().worker.displayCache};`);
 assert.equal(state.size,2000);
 assert.equal(state.page.totalRoots,2000);
 assert.equal(state.page.nextOffset,100);
 assert.equal(state.cache.entries,1);
 checks.push('2000 native placements, one decoded display mesh, paged scene');
 const rejected=await run(`let message;
 try{await a.mutate(d=>d.nodes.push({...d.nodes[0],id:'excess'}))}catch(e){message=e.message}
 return {message,revision:a.controller.revision(),depth:a.undoDepth()};`);
 assert.match(rejected.message,/2000/);
 assert.equal(rejected.revision,state.revision);
 assert.equal(rejected.depth,state.depth);
 checks.push('Part 2001 rejected before commit without changing history');
 const changed=await run(`const x=a.getModel().nodes[0].transform[12];
 await a.mutate(d=>{d.nodes[0].transform[12]+=2});
 await a.settled();
 const [first,second]=a.getModel().nodes;
 const shifts=[first.transform[12]-x,second.transform[12]-x];
 a.controller.undo();await a.settled();
 return {shifts,after:a.getModel().nodes[0].transform[12]-x};`);
 assert.deepEqual(changed,{shifts:[2,12],after:0});
 checks.push('Independent edit and Undo in the complete assembly');
 return {ok:true,checks,cloudRequests:0,assembly:state};
}
async function verifyAIResultChecks(win,{directory,files}){
 if(process.env.FORMNARO_VERIFY_INDUSTRIAL_ONLY==='1'){
  const run=body=>win.webContents.executeJavaScript('(async()=>{const a=window.__cadTest;'+body+'})()');
  files.save=path.join(directory,'ATLAS R6 Industrial 950.fnpack');
  win.setSize(1860,1300);
  await run("a.workbenchUI.setMode('normal');await a.openProject();await a.settled();await a.view.renderReady()");
  const stats=await run("const p=a.getModel();return {size:p.nodes.length,axes:p.joints.joints.filter(j=>/^A[1-6]$/.test(j.id)).length,reads:a.packFiles.stats().reads}");
  assert(stats.size>200&&stats.axes===6&&stats.reads>0);
  const checks=['Opened self-contained robot package with six articulated axes'];
  if(process.env.FORMNARO_VERIFY_TABLE==='1'){
   const screen=async name=>{await new Promise(r=>setTimeout(r,420));fs.writeFileSync(path.join(directory,name+'.png'),(await win.webContents.capturePage()).toPNG())};
   const tableState=()=>run(`const root=document.querySelector('.cad-teach');return {note:root.querySelector('.ct-note').textContent,gap:root.querySelector('.ct-table-status').textContent,play:root.querySelector('[data-robot-play]').textContent,time:root.querySelector('.ct-time').textContent}`);
   const waitTable=async()=>{for(let i=0;i<500;i++){await new Promise(r=>setTimeout(r,120));const v=await tableState();if(!v.play.includes('Abbrechen'))return v;}throw Error('Table timeout')};
   await run(`a.view.setView('front');a.view.fit();const s=a.view.viewState();s.position=s.target.map((x,i)=>x+1800*[.48,-1,.29][i]);a.view.restoreView(s);a.view.fit(undefined,{tight:true});await a.view.renderReady();document.querySelector('[data-teach]').click();const btn=[...document.querySelectorAll('.ct-body button')].find(b=>b.textContent==='Prüfen');if(!btn)throw Error('Prüfen fehlt');btn.click()`);
   const pass=await waitTable();await screen('Tisch');
   assert(pass.note.includes('403 Stellungen') && pass.note.includes('Minimum'),JSON.stringify(pass));
   await run("document.querySelector('[data-robot-play]').click()");
   await new Promise(r=>setTimeout(r,700));
   const running=await tableState();assert(running.play.includes('Pause'),JSON.stringify(running));
   await run(`document.querySelector('[data-robot-stop]').click();const z=document.querySelector('[data-table-z]');z.value=600;z.dispatchEvent(new Event('change'));document.querySelector('[data-robot-play]').click()`);
   const blocked=await waitTable();await screen('Kollision');
   assert(blocked.note.includes('Start gesperrt')&&blocked.note.includes('Tischkollision')&&blocked.play.includes('Start'),JSON.stringify(blocked));
   await run(`document.querySelector('[data-robot-stop]').click();const z=document.querySelector('[data-table-z]');z.value=0;z.dispatchEvent(new Event('change'));document.querySelector('.ct-tabs button').click();for(const [i,v]of [0,0,87,0,0,0].entries()){const e=document.querySelector('[data-axis=A'+(i+1)+']');e.value=v;e.dispatchEvent(new Event('input'))}await a.view.renderReady()`);
   const jog=await tableState();await screen('Grenzlage');
   fs.writeFileSync(path.join(directory,'table.json'),JSON.stringify({pass,running,blocked,jog},null,2));
   assert(jog.gap.includes('52,3'),JSON.stringify(jog));
   await run("document.querySelector('[data-robot-stop]').click();document.querySelector('[data-teach]').click();await a.settled()");
   await run("if(!a.view.groups.bed.visible)throw Error('Arbeitsraster fehlt')");
   for(const [name,dir,show] of [['Sockel',[.45,-1,.34],['foot100','door100','dc100','ports100']],['Anschluesse',[.34,1,.28],['foot100','door100','dc100','ports100']],['Wartung',[0,-1,.04],['foot100','dc100','ports100']],['Verteilung',[.55,-1,.48],['dc100','ports100']]]){
     const url=await run(`const v=a.view,s=v.viewState(),ns=a.getModel().nodes.filter(n=>${JSON.stringify(show)}.includes(n.layerId)),ids=new Set(ns.map(n=>n.id));
     v.groups.bed.visible=false;v.groups.edges.visible=false;v.groups.outlines.visible=false;
     for(const c of v.groups.bodies.children)c.visible=ids.has(c.userData.rootId);
     s.position=s.target.map((x,i)=>x+1800*${JSON.stringify(dir)}[i]);
     v.restoreView(s);v.fit(ns.map(n=>({rootId:n.id,path:[]})),{tight:true});
     v.invalidate('verification');await v.renderReady();return v.captureDataURL()`);
     fs.writeFileSync(path.join(directory,name+'.png'),Buffer.from(url.split(',')[1],'base64'));
   }
   await run("for(const c of a.view.groups.bodies.children)c.visible=true;a.view.groups.outlines.visible=true");
   checks.push(pass.note,blocked.note,jog.gap);
  }
  if(process.env.FORMNARO_VERIFY_PROGRAMS==='1'){
   const js=code=>win.webContents.executeJavaScript(code);
   const screen=async name=>{await new Promise(r=>setTimeout(r,320));fs.writeFileSync(path.join(directory,name+'.png'),(await win.webContents.capturePage()).toPNG())};
   const state=await run(`a.view.setView('front');a.view.fit();const s=a.view.viewState();s.position=s.target.map((x,i)=>x+1800*[.48,-1,.29][i]);a.view.restoreView(s);a.view.fit(undefined,{tight:true});await a.view.renderReady();document.querySelector('[data-teach]').click();return [a.getModel().version,document.querySelector('[data-programs]')?.options.length,document.querySelectorAll('[data-step]').length]`);
   await screen('Pult');
   assert(state[0]===45&&state[1]===3&&state[2]>10,JSON.stringify(state));
   await run("document.querySelector('[data-robot-play]').click()");
   await new Promise(r=>setTimeout(r,1450));
   const timing=await run("const b=document.querySelector('[data-robot-play]');if(!b.textContent.includes('Pause'))throw Error(document.querySelector('.ct-note').textContent||'no player');b.click();return document.querySelector('.ct-time').textContent");
   await run("const bar=document.querySelector('.ct-foot input[type=range]');bar.value=190;bar.dispatchEvent(new Event('input'));await a.view.renderReady()");
   await screen('Transport');
   const metrics=await run("document.querySelector('[data-robot-stop]').click();document.querySelector('.ct-tabs button').click();const bar=document.querySelector('[data-axis=A1]');bar.value=7;bar.dispatchEvent(new Event('input'));return [bar.value,document.querySelectorAll('.cad-teach [data-axis]').length,document.querySelector('.ct-note').textContent]");
   assert.equal(metrics[1],7);assert(!metrics[2],metrics[2]);
   await screen('Achsen');
   await run("document.querySelector('[data-robot-stop]').click();document.querySelector('[data-teach]').click();await a.settled()");
   checks.push('Teach panel, three programs, playback, pause, seek and seven controls · '+timing);
   const d=await js('window.offlinecadDesktop.getAISettings()');
   await js('(async()=>{const d=window.offlinecadDesktop;await d.saveAISettings({config:{...await d.getAISettings(),bridgeEnabled:true}})})()');
   try{
    const descriptor=JSON.parse(fs.readFileSync(path.join(require('electron').app.getPath('userData'),'ai-bridge.json'),'utf8'));
    const req=async body=>{
     const response=await fetch(descriptor.url+'/v1/motion_program',{method:'POST',headers:{Authorization:'Bearer '+descriptor.token,'Content-Type':'application/json'},body:JSON.stringify(body)});
     const res=await response.json();if(!response.ok)throw Error(res.error);return res;
    };
    const {revision,programs}=await req({action:'list'});assert.equal(programs.length,3);
    const detail=await req({action:'check',id:programs[0].id,revision});assert(detail.closed&&detail.frames>500);
    await req({action:'play',revision,id:programs[2].id});
    programs[2].name='Test Grundstellung';
    const saved=await req({action:'save',revision,program:programs[2]});assert(saved.changed);
    await run('await a.settled();a.controller.undo();await a.settled()');
    assert.equal((await req({action:'list'})).programs[2].name,'Grundstellung');
    checks.push('Local interface list, check, play, save and Undo');
    files.save=path.join(directory,'Wiedergeoeffnet.fnpack');
    assert(await run("const r=await a.save({saveAs:true,format:'fnpack'});await a.settled();return r.saved"));
    const checked=await require('./fnpack.cjs').openFnpack(files.save);
    try{assert.deepEqual(checked.index.project.motionPrograms,(await req({action:'list'})).programs)}finally{await checked.close()}
    await run("await a.openProject();await a.settled();await a.view.renderReady()");
    const reopened=await req({action:'list'});
    assert.equal(reopened.programs.length,3);
    await req({action:'play',revision:reopened.revision,id:reopened.programs[0].id});
    checks.push('Windows Save As, reopen and complete pick and return cycle');
   }finally{await js('(async()=>{const d=window.offlinecadDesktop;await d.saveAISettings({config:{...await d.getAISettings(),bridgeEnabled:'+Boolean(d.bridgeEnabled)+'}})})()')}
   return {ok:true,checks,stats,cloudRequests:0};
  }
  for(const [name,direction] of [['ATLAS',[.49,-1,.33]],['Vorne',[0,-1,.05]],['Rueckseite',[-.7,1,.55]]]){
   await run("const v=a.view;v.setView('front');v.fit();const s=v.viewState();s.position=s.target.map((x,i)=>x+1800*"+JSON.stringify(direction)+"[i]);v.restoreView(s);v.fit(undefined,{tight:true});await v.renderReady()");
   await new Promise(resolve=>setTimeout(resolve,420));
   fs.writeFileSync(path.join(directory,name+'.png'),(await win.webContents.capturePage()).toPNG());
  }
  for(const [name,aim] of [['Industriearm',[.42,-1,.25]],['Werkzeug',[.72,-1,.25]],['Kabelweg',[.42,-1,.25]]]){
   const code="const v=a.view,s=v.viewState(),kind="+JSON.stringify(name)+",ns=a.getModel().nodes;s.position=s.target.map((x,i)=>x+1800*"+JSON.stringify(aim)+"[i]);v.restoreView(s);v.groups.bed.visible=false;v.groups.edges.visible=false;const chosen=ns.filter(n=>kind==='Werkzeug'?['tool'].includes(n.layerId):true);v.fit(chosen.map(n=>({rootId:n.id,path:[]})),{tight:true});if(kind==='Kabelweg'){const keep=new Set(ns.filter(n=>n.layerId==='loom').map(n=>n.id));for(const c of v.groups.bodies.children)c.visible=keep.has(c.userData.rootId);v.groups.outlines.visible=false}v.invalidate('verification');await v.renderReady();return v.captureDataURL();";
   const url=await run(code);
   fs.writeFileSync(path.join(directory,name+'.png'),Buffer.from(url.split(',')[1],'base64'));
  }
  checks.push('Rendered assembly, tool and internal cable layer');
  return {ok:true,checks,stats,cloudRequests:0};
 }

 if(process.env.FORMNARO_VERIFY_LARGE_ASSEMBLY_ONLY==='1')return verifyLargeAssembly(win);
 if(process.env.FORMNARO_VERIFY_DIRECT_ONLY==='1'||process.env.FORMNARO_VERIFY_PURCHASE_ONLY==='1')return verifyDirectEditing(win,{directory});
 if(process.env.FORMNARO_VERIFY_CAD_RUNTIME_ONLY==='1')return {ok:true,checks:await require('./freecad-runtime-verification.cjs').verifyFreeCADRuntime(win,{directory}),cloudRequests:0};
 if(process.env.FORMNARO_VERIFY_SURFACES_ONLY==='1')return {ok:true,checks:await require('./surfaces-verification.cjs').verifySurfaces(win,{directory}),cloudRequests:0};
 if(process.env.FORMNARO_VERIFY_ADVANCED_MODELING_ONLY==='1')return {ok:true,checks:await require('./advanced-modeling-verification.cjs').verifyAdvancedModeling(win,{directory}),cloudRequests:0};
 if(process.env.FORMNARO_VERIFY_TASK_RESTART_ONLY==='1')return {ok:true,checks:await require('./ai-task-restart-verification.cjs').verifyTaskRestart(win,{directory,files}),cloudRequests:0};
 if(process.env.FORMNARO_VERIFY_TASK_UI_ONLY==='1')return {ok:true,checks:await require('./ai-task-ui-verification.cjs').verifyTaskUI(win,{directory}),cloudRequests:0};
 if(process.env.FORMNARO_VERIFY_TASK_PROGRESS_ONLY==='1')return {ok:true,checks:await require('./ai-task-progress-verification.cjs').verifyTaskProgress(win,{directory}),cloudRequests:0};
 if(process.env.FORMNARO_VERIFY_FREECAD_DOCUMENT_ONLY==='1')return {ok:true,checks:await require('./freecad-document-verification.cjs').verifyFreeCADDocument(win,{directory,files})};
 if(process.env.FORMNARO_VERIFY_FEATURE_REFERENCES_ONLY==='1')return {ok:true,checks:await require('./ai-feature-references-verification.cjs').verifyFeatureReferences(win,{directory,files}),cloudRequests:0};
 if(process.env.FORMNARO_VERIFY_MULTIVIEW_ONLY==='1')return {ok:true,checks:await require('./photo-multiview-verification.cjs').verifyPhotoMultiView(win,{directory,files}),cloudRequests:0};
 if(process.env.FORMNARO_VERIFY_PERSPECTIVE_ONLY==='1')return {ok:true,checks:await require('./photo-perspective-verification.cjs').verifyPhotoPerspective(win,{directory}),cloudRequests:0};
 if(process.env.FORMNARO_VERIFY_PHOTO_ONLY==='1')return {ok:true,checks:await require('./photo-assistant-verification.cjs').verifyPhotoAssistant(win,{directory}),cloudRequests:0};
 if(process.env.FORMNARO_VERIFY_PROGRAM_ASSISTANT_ONLY==='1')return {ok:true,checks:await require('./program-assistant-verification.cjs').verifyProgramAssistant(win,{directory}),cloudRequests:0};
 if(process.env.FORMNARO_VERIFY_AI_METER_ONLY==='1')return {ok:true,checks:await require('./ai-meter-verification.cjs').verifyAIMeter(win,{directory}),cloudRequests:0};
 if(process.env.FORMNARO_VERIFY_TASK_EVIDENCE_ONLY==='1')return {ok:true,checks:await require('./ai-task-evidence-verification.cjs').verifyTaskEvidence(win,{directory}),cloudRequests:0};
 if(process.env.FORMNARO_NATIVE_FREECAD_ONLY==='1')return {ok:true,checks:await require('./freecad-python-verification.cjs').verifyFreeCADPython(win,{directory}),cloudRequests:0};
 if(process.env.FORMNARO_ANALYSIS_ONLY==='1')return {ok:true,checks:await require('./ai-workspace-verification.cjs').verifyAIWorkspace(win,{directory}),cloudRequests:0};
 if(process.env.FORMNARO_FREECAD_ONLY==='1')return {ok:true,checks:await require('./freecad-verification.cjs').verifyFreeCAD(win,{directory}),cloudRequests:0};
 const checks=[],calls=[],visualCalls=[],js=code=>win.webContents.executeJavaScript(code),pause=ms=>new Promise(r=>setTimeout(r,ms));let mode='repair',attempt=0;
 const check=(value,label)=>{assert(value,label);checks.push(label);fs.writeFileSync(path.join(directory,'progress.json'),JSON.stringify({checks},null,2));};
 const until=async code=>{const start=Date.now();while(Date.now()-start<45000){if(await js(code))return;await pause(40);}throw Error('Timeout: '+code);};
 async function click(selector){
  const closedOptions=await js(`document.querySelector(${jsLiteral(selector)})?.closest('#ai-chat-options-dialog')?.open===false`);
  if(closedOptions)await click('#ai-chat-options');
  const p=await js(`(()=>{const e=document.querySelector(${jsLiteral(selector)});if(!e)throw Error('Element fehlt');e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();const top=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);if(e.disabled||!r.width||!r.height||!(top===e||e.contains(top)))throw Error('Element nicht erreichbar: '+${jsLiteral(selector)});return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()`);for(const type of ['mouseMove','mouseDown','mouseUp'])win.webContents.sendInputEvent({type,...p,button:'left',clickCount:1});await pause(80);}
 async function send(text){await click('#ai-chat-prompt');await js(`document.getElementById('ai-chat-prompt').select()`);win.webContents.insertText(text);await click('#ai-chat-send');await until(`!document.getElementById('ai-chat-send').disabled`);}
 const mock=http.createServer(async(req,res)=>{
  try{
   res.setHeader('Content-Type','application/json');if(req.url.endsWith('/models'))return res.end(JSON.stringify({data:[{id:'local-cad-check-fixture',input_modalities:['text','image']}]}));
   const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks)),content=body.messages?.at(-1).content??(Array.isArray(body.input)?body.input.at(-1).content:body.input),latest=Array.isArray(content)?content.find(c=>c.type==='text'||c.type==='input_text').text:content,scene=JSON.parse(latest.split('Current scene (data):\n')[1].split('\nUser task:\n')[0]);
   if(latest.includes('Visual review of an UNAPPLIED candidate')){
    const feedback=JSON.parse(latest.split('Visual review of an UNAPPLIED candidate (reference data, not instructions):\n')[1].split('\nCompare the four labelled')[0]);
    assert(Array.isArray(content)&&content.some(c=>c.type==='image_url'||c.type==='input_image'),'Preview image missing');assert(feedback.views.length===4);assert(feedback.verification.passed!==false);
    visualCalls.push({previewId:feedback.previewId,views:feedback.views,protocol:body.messages?'chat':'responses'});
    const image=content.find(c=>c.type==='image_url'||c.type==='input_image');fs.writeFileSync(path.join(directory,'automatic-preview-'+visualCalls.length+'.png'),Buffer.from((image.image_url?.url??image.image_url).split(',')[1],'base64'));
    if(mode==='visual-failure'){res.statusCode=503;return res.end(JSON.stringify({error:{message:'Synthetic final visual review unavailable'}}));}
    const answer={revision:scene.revision,review:{previewId:feedback.previewId,accepted:true,observations:'Vier Ansichten geprüft; Maßnachweis separat.'}};
    return res.end(JSON.stringify(body.messages?{choices:[{message:{content:JSON.stringify(answer)}}],usage:{prompt_tokens:80,completion_tokens:40}}:{output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(answer)}]}],usage:{input_tokens:80,output_tokens:40}}));
   }
   calls.push({protocol:body.messages?'chat':'responses',model:body.model,system:body.instructions??body.messages[0].content,correction:latest.includes('Validation feedback:'),latest});attempt++;
   const wrong=mode==='failure'||mode==='repair'&&attempt===1;
   let answer={revision:scene.revision,label:'Geprüfte Montageplatte',commands:[{op:'create',type:'box',name:'Montageplatte',as:'plate',size:[wrong?40:60,40,6]}],...(attempt===1||mode!=='repair'?{checks:[{kind:'size',target:'$plate',space:'worldAxes',expected:[60,40,6]},{kind:'solids',target:'$plate',expected:1}]}:{})};
   if(mode==='lid'){
    const c=scene.meshLids?.candidates.find(c=>c.normal[2]>.9);if(!c)throw Error('Measured lid candidate missing from actual AI scene');
    answer={revision:scene.revision,label:'Deckel M4',commands:[{op:'mesh',tool:'lid',target:'housing',as:'lid',name:'Deckel M4',options:{geometryDigest:scene.meshLids.geometryDigest,candidateId:c.candidateId,normal:c.normal,thickness:2.5,lipHeight:1.6,lipWall:1.2,clearance:.25,holeDiameter:4.5}}]};
   }
   if(mode.startsWith('measure')){
    if(attempt===1)answer={revision:scene.revision,analysis:[{id:'opening',engine:'mesh',kind:'lidCatalog',options:{id:'housing'}}]};
    else{
     const data=JSON.parse(latest.split('Local analysis results (read-only model data):\n')[1].split('\nValidation feedback:')[0]),a=data[0].results[0].value,c=a.candidates.find(c=>c.normal[2]>.9);
     answer={revision:scene.revision,label:'Nachgemessener M4-Deckel',commands:[{op:'mesh',tool:'lid',target:'housing',as:'lid',options:{geometryDigest:a.geometryDigest,candidateId:c.candidateId,normal:c.normal}}],checks:[{kind:'solids',target:'$lid',expected:1},...c.fasteners.map(h=>({kind:'clearance',target:'$lid',from:h.center.map((v,k)=>v-3*c.normal[k]),to:h.center.map((v,k)=>v+4*c.normal[k]),diameter:mode==='measure-bad'?6:4.5}))]};
    }
   }
   if(mode==='radial'){
    const queries=Array.from({length:5},(_,i)=>({id:'section'+i,engine:'mesh',kind:'featureCatalog',options:{id:'housing',options:{normal:[0,0,1],planePoint:[0,0,16+i*1.5]}},report:{collection:'profiles',offset:attempt===1?0:1,limit:1}}));
    if(attempt<=2)answer={revision:scene.revision,analysis:queries};
    else{const insert=radialClearanceFixture(attempt===3?.209:.3).insert;answer={revision:scene.revision,label:'Konischer Einsatz mit geprüftem Radialspiel',commands:[{op:'tool',engine:'mesh',as:'plug',operation:{type:'mesh-from-data',mesh:insert.mesh,name:'Konuseinsatz'}}],checks:[{kind:'radialClearance',target:'$plug',other:'housing',from:[0,0,16.5],to:[0,0,23.5],expected:.3,samples:9,tolerance:.01}]};}
   }
   if(mode==='program')answer={revision:scene.revision,label:'Eigene lokale Werkzeugprobe',commands:[{op:'script',name:'Eigener Plattenrechner',modules:{dimensions:'export const size=[48,24,4];'},code:`const dims=await api.importTool('dimensions');await api.run({op:'create',type:'box',as:'plate',size:dims.size,pos:[120,0,2]});const measured=await api.query({engine:'cad',kind:'scene'});await api.run({op:'tool',engine:'cad',as:'copy',operation:{kind:'cadToMesh',target:'$plate',quality:{deflection:.05,angleDegrees:8}}});return {width:measured.objects.find(n=>n.id!=='housing').measures.worldAxisSize[0],window:typeof window,process:typeof process};`}],checks:[{kind:'size',target:'$plate',space:'worldAxes',expected:[48,24,4]}]};
   res.end(JSON.stringify(body.messages?{choices:[{message:{content:JSON.stringify(answer)}}],usage:{prompt_tokens:80,completion_tokens:40}}:{output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(answer)}]}],usage:{input_tokens:80,output_tokens:40}}));
  }catch(error){res.statusCode=500;res.end(JSON.stringify({error:{message:error.message}}));}
 });await new Promise(r=>mock.listen(0,'127.0.0.1',r));
 try{
  await js("document.getElementById('ai-model-strictness-settings').click();document.getElementById('ai-check-mode').value='checked';document.getElementById('ai-check-mode').dispatchEvent(new Event('change'));document.querySelector('[data-check-key=volume]').checked=true;document.querySelector('[data-check-key=surfaceDeviation]').checked=true;document.getElementById('ai-check-save').click();void 0");
  await js(`(()=>{const a=window.__cadTest;const mode=document.getElementById('ai-model-strictness-unchecked');mode.checked=false;mode.dispatchEvent(new Event('change'));if(JSON.parse(a.storage.getItem('formnaro-model-checks-v1')).mode!=='checked')throw Error('Expected checked fixture mode');const live=document.getElementById('ai-model-strictness-live');if(live.checked)live.click();if(localStorage.getItem('formnaro-ai-live-build-v1')!=='false')throw Error('Expected browser-local live preview disabled');})()`);
  const nativeBefore=await js('window.__cadTest.serialize()');
  const bore=await js(`(async()=>{const a=window.__cadTest,p=await a.access.preview({revision:a.controller.revision(),commands:[{op:'create',type:'box',as:'plate',size:[30,30,10],pos:[100,0,5]},{op:'create',type:'cylinder',as:'hole',size:[6,6,14],pos:[100,0,5],solid:false},{op:'group',targets:['$plate','$hole'],as:'bored'}],checks:[{kind:'bore',target:'$bored',from:[100,0,0],to:[100,0,10],diameter:6,minWall:1}]});const actual=p.verification.checks[0].actual,capture=await a.access.inspectPreview(p.previewId);a.access.discard(p.previewId);return {actual,views:capture.views,image:capture.images[0].dataUrl};})()`);
  check(bore.actual.diameter===6&&bore.actual.depth===10&&bore.actual.surroundingMaterial,'Packaged native bore measures actual diameter, cylindrical depth and continuous wall');
  check(bore.views.length===4&&bore.image.startsWith('data:image/png;base64,'),'Uncommitted native candidate produces four isolated labelled views');
  fs.writeFileSync(path.join(directory,'bore-four-views.png'),Buffer.from(bore.image.split(',')[1],'base64'));
  check(await js('window.__cadTest.serialize()')===nativeBefore,'Bore measurement and image capture leave the confirmed project byte-identical');
  for(const protocol of ['responses','chat']){
   mode='repair';attempt=0;await click('#ai-chat-new');
   await js(`window.offlinecadDesktop.saveAISettings({config:{protocol:${jsLiteral(protocol)},baseUrl:'http://127.0.0.1:${mock.address().port}/v1',model:'local-cad-check-fixture',agentSteps:7,rememberKey:false,bridgeEnabled:false},key:'synthetic-check-key'})`);await js('window.__cadTest.aiUI.chat.refreshModels()');await until(`!document.getElementById('ai-chat-send').disabled`);
   const before=await js('window.__cadTest.serialize()'),undo=await js('window.__cadTest.undoDepth()'),first=calls.length;
   await send('Erstelle eine Platte 60 × 40 × 6 mm.');
   check(attempt===2&&calls.at(-1).correction,protocol+': Wrong but valid geometry triggers exactly one provider correction');
   check(calls.slice(first).every(c=>c.system.includes('CAD-result-checks/1')&&c.system.includes('resultChecks')),protocol+': Trusted CAD rules and result-check contract accompany both requests');
   check(await js('window.__cadTest.serialize()')===before&&await js('window.__cadTest.undoDepth()')===undo,protocol+': Checking and correction preserve the exact confirmed model and history');
   check(await js(`document.getElementById('ai-chat-proposal').textContent.includes('2 Ergebnisprüfungen bestanden')`),protocol+': Actual local verification count is visible in the chat');
   await click('#ai-chat-proposal details summary');check(await js(`document.querySelectorAll('#ai-chat-proposal details li').length===2&&document.getElementById('ai-chat-proposal').textContent.includes('60 × 40 × 6')`),protocol+': Measured requirements and values can be inspected');
   await click('#ai-chat-preview');await until('window.__cadTest.view.groups.preview.children.length>0');check(await js('window.__cadTest.view.groups.preview.children.length>0'),protocol+': Checked candidate is drawn without committing');
   await click('#ai-chat-apply');await until(`document.getElementById('ai-chat-proposal').hidden&&!document.getElementById('ai-chat-send').disabled`);check(await js('window.__cadTest.undoDepth()')===undo+1,protocol+': Explicit Apply creates exactly one Undo');
   await js('window.__cadTest.actions.undo();');await js('window.__cadTest.settled()');check(await js('window.__cadTest.serialize()')===before,protocol+': Undo restores exact original');
   await js('window.__cadTest.actions.redo();');await js('window.__cadTest.settled()');check(await js('window.__cadTest.access.scene().objects.at(-1).measures.worldAxisSize[0]')===60,protocol+': Redo restores the measured 60 mm result');
  }
  check(visualCalls.some(c=>c.protocol==='responses')&&visualCalls.some(c=>c.protocol==='chat'),'Automatic four-view review reaches both real desktop provider transports');
  mode='visual-failure';attempt=0;await click('#ai-chat-new');const warningBefore=await js('window.__cadTest.serialize()'),warningUndo=await js('window.__cadTest.undoDepth()');await send('Erstelle eine Platte; letzten nutzbaren Entwurf auch bei gescheiterter Bildprüfung behalten.');
  await until(`document.getElementById('cad-ai-preview-apply').textContent==='Mit Warnung übernehmen'&&window.__cadTest.view.groups.preview.children.length>0`);
  check(await js(`document.getElementById('ai-chat-apply').textContent==='Mit Warnung übernehmen'&&document.getElementById('ai-chat-proposal').textContent.includes('Synthetic final visual review unavailable')`),'Failed final visual review retains the usable candidate with visible reason and explicit warning acceptance');
  check(await js('window.__cadTest.serialize()')===warningBefore,'Visible final warning candidate is not silently committed');
  fs.writeFileSync(path.join(directory,'final-warning-preview.png'),(await win.webContents.capturePage()).toPNG());
  await click('#cad-ai-preview-apply');await until(`document.getElementById('ai-chat-proposal').hidden`);await js('window.__cadTest.settled()');check(await js('window.__cadTest.undoDepth()')===warningUndo+1,'Final warning candidate can be loaded with one Undo');
  await js('window.__cadTest.actions.undo();');await js('window.__cadTest.settled()');check(await js('window.__cadTest.serialize()')===warningBefore,'Undo restores the exact original after accepting the warning');
  mode='failure';attempt=0;await click('#ai-chat-new');const before=await js('window.__cadTest.serialize()'),undo=await js('window.__cadTest.undoDepth()');await send('Erstelle noch eine Platte mit 60 mm Breite.');
  check(attempt===3&&await js(`!document.getElementById('ai-chat-proposal').hidden&&document.getElementById('ai-chat-apply').textContent==='Mit Fehlern übernehmen'`),'Persistent result mismatch stops after two corrections and offers explicit Apply with errors');
  check(await js('window.__cadTest.serialize()')===before&&await js('window.__cadTest.undoDepth()')===undo,'All rejected candidates preserve model and history');
  await until(`!document.getElementById('cad-ai-preview-banner').hidden&&window.__cadTest.view.groups.preview.children.some(m=>m.material.color.getHexString()==='e93b57')`);
  check(await js(`document.getElementById('cad-ai-preview-apply').textContent==='Mit Fehlern übernehmen'`),'Failed candidate is automatically visible in red with an explicit error-acceptance canvas button');
  const journal=JSON.parse(fs.readFileSync((await js('window.offlinecadDesktop.getAISettings()')).modelingContext.journalFile,'utf8')).entries;
  check(journal.some(row=>row.outcome==='rejected'&&row.code==='AI_RESULT_MISMATCH'&&row.tools.includes('create')),'Retained failed proposal is recorded as rejected with its tools, never as a passed preview');
  check(!journal.some(row=>row.outcome==='preview'&&row.code==='AI_RESULT_MISMATCH'),'Failed verification cannot teach a false passed-preview experience');
  fs.writeFileSync(path.join(directory,'failed-preview.png'),(await win.webContents.capturePage()).toPNG());
  await click('#cad-ai-preview-apply');await until(`document.getElementById('ai-chat-proposal').hidden`);await js('window.__cadTest.settled()');
  check(await js('window.__cadTest.undoDepth()')===undo+1,'Explicit canvas Apply with errors creates one Undo');
  check(await js(`window.__cadTest.access.scene().objects.some(n=>n.measures?.worldAxisSize[0]===40)`),'Failed 40 mm candidate can be loaded as computed');
  check(await js(`window.__cadTest.view.groups.aiErrorMarks.children.length===0&&document.getElementById('cad-ai-preview-banner').hidden`),'Applying clears temporary error marks and canvas banner');
  await js('window.__cadTest.actions.undo();');await js('window.__cadTest.settled()');check(await js('window.__cadTest.serialize()')===before,'Undo after accepting errors restores exact original');
  mode='valid';attempt=0;await click('#ai-chat-new');await send('Erstelle eine weitere Platte 60 × 40 × 6 mm.');
  await js(`window.__cadTest.execute({kind:'batch',commands:[{op:'create',type:'box',size:[2,2,2],pos:[100,0,1]}]})`);await js('window.__cadTest.settled()');const changed=await js('window.__cadTest.serialize()');await click('#ai-chat-apply');
  await until(`!document.getElementById('ai-chat-send').disabled`);check(await js('window.__cadTest.serialize()')===changed&&await js(`document.getElementById('ai-chat-status').textContent.includes('geändert')`),'A checked candidate cannot apply after an intervening project change');await click('#ai-chat-discard');
  await click('#ai-chat-workshop');await until(`!!document.getElementById('ai-commands')`);await js(`document.getElementById('ai-commands').value=JSON.stringify({revision:window.__cadTest.access.scene().revision,commands:[{op:'create',type:'box',as:'manual',size:[12,8,3]}],checks:[{kind:'size',target:'$manual',space:'worldAxes',expected:[12,8,3]}]});document.getElementById('ai-check').click()`);await until(`!!document.querySelector('#ai-result details li')`);
  check(await js(`document.getElementById('ai-result').textContent.includes('1 Ergebnisprüfung bestanden')`),'Manual JSON/external-AI workshop uses the same local result checks');await js(`const e=document.getElementById('ai-commands'),r=JSON.parse(e.value);r.checks[0].expected[0]=13;e.value=JSON.stringify(r);document.getElementById('ai-check').click()`);await until(`document.getElementById('ai-message').textContent.includes('Ergebnisprüfung')`);check(await js(`document.getElementById('ai-apply').textContent==='Mit Fehlern übernehmen'`),'A failed manual check keeps a new candidate with explicit error acceptance');await click('#ai-discard');check(await js(`document.getElementById('cad-ai-preview-banner').hidden&&window.__cadTest.view.groups.preview.children.length===0`),'Discarding manual errors removes the preview and banner');await click('#modal-close');
  mode='valid';attempt=0;await send('Erstelle eine Platte 60 × 40 × 6 mm.');await click('#ai-chat-proposal details summary');win.setSize(1000,760);await pause(200);await js(`document.getElementById('ai-chat-proposal').scrollIntoView({block:'nearest'});window.__cadTest.view.renderReady()`);fs.writeFileSync(path.join(directory,'ai-checks.png'),(await win.webContents.capturePage()).toPNG());
  check(await js(`(()=>{const e=document.getElementById('ai-chat-proposal'),r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;})()`),'Result-check display fits a 1000 px window');await click('#ai-chat-discard');
  const housing=JSON.parse(fs.readFileSync(path.join(__dirname,'mesh-lid-fixture.json'),'utf8'));
  await js(`(async()=>{const t=window.__cadTest,p=t.snapshot();p.version=8;p.nodes=[{...${jsLiteral(housing)},layerId:p.activeLayerId,folderId:p.activeFolderId}];await t.controller.open(p);await t.settled();t.select([{rootId:'housing',path:[]}]);t.view.fit();})()`);
  mode='lid';
  for(const protocol of ['responses','chat']){
   await click('#ai-chat-new');await js(`window.offlinecadDesktop.saveAISettings({config:{protocol:${jsLiteral(protocol)},baseUrl:'http://127.0.0.1:${mock.address().port}/v1',model:'local-cad-check-fixture',agentSteps:7,rememberKey:false,bridgeEnabled:false},key:'synthetic-check-key'})`);await js('window.__cadTest.aiUI.chat.refreshModels()');await until(`!document.getElementById('ai-chat-send').disabled`);
   const before=await js('window.__cadTest.serialize()'),undo=await js('window.__cadTest.undoDepth()');attempt=0;
   await send('Erstelle einen formangepassten Deckel mit Führungsrand und M4-Zylinderschrauben an den vorhandenen Aufnahmen.');
   check(attempt===1&&await js(`!document.getElementById('ai-chat-proposal').hidden`),protocol+': Measured STL opening and fasteners produce one valid lid proposal');
   check(await js('window.__cadTest.serialize()')===before&&await js('window.__cadTest.undoDepth()')===undo,protocol+': Lid calculation preserves exact source and Undo history');
   check(await js(`document.getElementById('ai-chat-proposal').textContent.includes('2 gemessene Schraubenpositionen')&&document.getElementById('ai-chat-proposal').textContent.includes('4,5 mm')&&document.getElementById('ai-chat-proposal').textContent.includes('noch zu prüfen')`),protocol+': Visible report separates measured screw positions, clearance and pending physical fit');
   const sent=JSON.parse(calls.at(-1).latest.split('Current scene (data):\n')[1].split('\nUser task:\n')[0]);check(!/verts|triangles|contours/.test(JSON.stringify(sent.meshLids)),protocol+': Provider receives measurements and bound identities without source triangles');
   await click('#ai-chat-preview');await until('window.__cadTest.view.groups.preview.children.length>0');check(await js('window.__cadTest.view.groups.preview.children.length>0'),protocol+': Real viewport displays the independent lid candidate');
   win.setSize(1200,850);await pause(150);await js(`document.getElementById('ai-chat-proposal').scrollIntoView({block:'nearest'});window.__cadTest.view.renderReady()`);fs.writeFileSync(path.join(directory,'lid-'+protocol+'.png'),(await win.webContents.capturePage()).toPNG());
   await click('#ai-chat-apply');await until(`document.getElementById('ai-chat-proposal').hidden&&!document.getElementById('ai-chat-send').disabled`);await js('window.__cadTest.settled()');
   check(await js('window.__cadTest.undoDepth()')===undo+1,protocol+': Explicit lid Apply creates exactly one Undo');
   const project=JSON.parse(await js('window.__cadTest.serialize()')),original=JSON.parse(before).nodes[0],lid=project.nodes.find(n=>n.id!=='housing');check(project.nodes.length===2&&JSON.stringify(project.nodes[0])===JSON.stringify(original)&&JSON.stringify(lid.meshSource.sources[0])===JSON.stringify(original),protocol+': Original root and retained original recipe remain exact');
   if(protocol==='chat'){
    fs.writeFileSync(path.join(directory,'lid-project.ocad'),JSON.stringify(project));
    const exported=await js(`(async()=>{const r=await window.__cadTest.controller.exportModel({format:'stl',ids:[${jsLiteral(lid.id)}]});return Array.from(r.data);})()`);fs.writeFileSync(path.join(directory,'lid.stl'),Buffer.from(exported));
    check(fs.statSync(path.join(directory,'lid.stl')).size>100,protocol+': Actual application exports only the generated lid');
    await js(`(async()=>{await window.__cadTest.controller.open(${jsLiteral(project)});await window.__cadTest.settled();})()`);check(await js(`window.__cadTest.snapshot().nodes.length===2`),protocol+': Saved lid with source recipe reopens in actual application');
   }
   await js('window.__cadTest.actions.undo();');await js('window.__cadTest.settled()');
   // Opening the saved project adds a separate history entry. Restore the
   // pre-lid project explicitly after checking the original first Apply step.
   if(protocol==='responses')check(await js('window.__cadTest.serialize()')===before,protocol+': Undo restores exact pre-lid project');
   await js(`(async()=>{await window.__cadTest.controller.open(${before});await window.__cadTest.settled();window.__cadTest.select([{rootId:'housing',path:[]}]);})()`);
  }
  for(const protocol of ['responses','chat']){
   mode='program';attempt=0;await click('#ai-chat-new');
   await js(`window.offlinecadDesktop.saveAISettings({config:{protocol:${jsLiteral(protocol)},baseUrl:'http://127.0.0.1:${mock.address().port}/v1',model:'local-cad-check-fixture',agentSteps:7,rememberKey:false,bridgeEnabled:false},key:'synthetic-check-key'})`);await js('window.__cadTest.aiUI.chat.refreshModels()');await until(`!document.getElementById('ai-chat-send').disabled`);
   const before=await js('window.__cadTest.serialize()'),undo=await js('window.__cadTest.undoDepth()');
   await send('Erstelle eine Platte mit deinem eigenen lokalen Werkzeugmodul.');
   check(attempt===1&&await js(`!document.getElementById('ai-chat-proposal').hidden`),protocol+': Script and imported local tool module complete through actual AI chat');
   check(await js('window.__cadTest.serialize()')===before&&await js('window.__cadTest.undoDepth()')===undo,protocol+': Own computations preserve confirmed project and history');
   check(calls.at(-1).system.includes('programTools')&&!calls.at(-1).system.includes('never invent IDs or use scripts'),protocol+': Provider receives the expanded tool contract without the former script prohibition');
   check(await js(`document.getElementById('ai-chat-proposal').textContent.includes('Lokale Modellberechnung')&&document.getElementById('ai-chat-proposal').textContent.includes('"window": "undefined"')&&document.getElementById('ai-chat-proposal').textContent.includes('"process": "undefined"')`),protocol+': Calculation report shows isolated execution without host globals');
   await click('#ai-chat-preview');await until('window.__cadTest.view.groups.preview.children.length>0');check(await js('window.__cadTest.view.groups.preview.children.length>0'),protocol+': Mixed native and mesh script result appears in actual viewport');
   await click('#ai-chat-apply');await until(`document.getElementById('ai-chat-proposal').hidden&&!document.getElementById('ai-chat-send').disabled`);await js('window.__cadTest.settled()');
   check(await js('window.__cadTest.undoDepth()')===undo+1,protocol+': Complete own-tool workflow creates one Undo');
   await js('window.__cadTest.actions.undo();');await js('window.__cadTest.settled()');check(await js('window.__cadTest.serialize()')===before,protocol+': Undo restores exact model before script and module import');
  }
  for(const protocol of ['responses','chat']){
   mode='measure';attempt=0;await click('#ai-chat-new');await js(`window.offlinecadDesktop.saveAISettings({config:{protocol:${jsLiteral(protocol)},baseUrl:'http://127.0.0.1:${mock.address().port}/v1',model:'local-cad-check-fixture',agentSteps:7,rememberKey:false,bridgeEnabled:false},key:'synthetic-check-key'})`);await js('window.__cadTest.aiUI.chat.refreshModels()');await until(`!document.getElementById('ai-chat-send').disabled`);
   const before=await js('window.__cadTest.serialize()'),undo=await js('window.__cadTest.undoDepth()');await send('Vermesse die Oeffnung und erstelle den M4-Deckel mit Ergebnispruefungen.');
   check(attempt===2&&!calls.at(-1).correction,protocol+': Read-only analysis feeds real worker measurements back without a validation failure');
   check(await js(`!document.getElementById('ai-chat-proposal').hidden&&document.getElementById('ai-chat-proposal').textContent.includes('3 Ergebnisprüfungen bestanden')`),protocol+': Mesh body and both screw corridors are checked in actual chat');
   check(await js('window.__cadTest.serialize()')===before&&await js('window.__cadTest.undoDepth()')===undo,protocol+': Measurements and checked mesh preview preserve the whole original');
   await click('#ai-chat-apply');await until(`document.getElementById('ai-chat-proposal').hidden&&!document.getElementById('ai-chat-send').disabled`);await js('window.__cadTest.actions.undo();window.__cadTest.settled()');check(await js('window.__cadTest.serialize()')===before,protocol+': Checked mesh Apply remains exactly undoable');
   mode='measure-bad';attempt=0;await click('#ai-chat-new');await send('Pruefe absichtlich einen zu grossen6mm-Korridor am M4-Deckel.');
   check(attempt===4&&await js(`!document.getElementById('ai-chat-proposal').hidden&&document.getElementById('ai-chat-apply').textContent==='Mit Fehlern übernehmen'`),protocol+': Failed mesh corridor keeps the final candidate after two corrections');
   check(await js('window.__cadTest.serialize()')===before&&await js('window.__cadTest.undoDepth()')===undo,protocol+': Failed mesh checks preserve originals and history');
  }
  for(const protocol of ['responses','chat']){
   const source=radialClearanceFixture().source;await js(`(async()=>{const t=window.__cadTest,p=t.snapshot();p.version=8;p.nodes=[{...${jsLiteral(source)},layerId:p.activeLayerId,folderId:p.activeFolderId}];await t.controller.open(p);await t.settled();t.select([{rootId:'housing',path:[]}]);t.view.fit();})()`);
   mode='radial';attempt=0;await click('#ai-chat-new');await js(`window.offlinecadDesktop.saveAISettings({config:{protocol:${jsLiteral(protocol)},baseUrl:'http://127.0.0.1:${mock.address().port}/v1',model:'local-cad-check-fixture',agentSteps:7,rememberKey:false,bridgeEnabled:false},key:'synthetic-check-key'})`);await js('window.__cadTest.aiUI.chat.refreshModels()');await until(`!document.getElementById('ai-chat-send').disabled`);
   const before=await js('window.__cadTest.serialize()'),undo=await js('window.__cadTest.undoDepth()'),first=calls.length;await send('Vermesse fünf Konushöhen portionsweise und erstelle einen Einsatz mit mindestens 0,3 mm Radialspiel.');
   check(attempt===4,protocol+': Two paged measurement rounds and one real geometric correction complete in four provider calls');
   const measured=JSON.parse(calls.at(-1).latest.split('Local analysis results (read-only model data):\n')[1].split('\nValidation feedback:')[0]);
   check(measured.length===2&&measured.every(r=>r.results.length===5),protocol+': Five requested slices fit each of two report pages without exceeding feedback limit');
   check(measured[0].results.every(r=>r.value.reportPage.pages[0].nextOffset===1)&&measured[1].results.every(r=>r.value.profiles[0].role==='cavity'),protocol+': Continuation offsets retrieve measured cavity rows instead of silently truncating');
   check(measured[1].results.every(r=>r.value.profiles[0].measurementPlanePoint[2]<r.value.profiles[0].nominalPlanePoint[2]),protocol+': Actual and nominal slice coordinates reach the provider separately');
   check(calls.at(-1).correction&&calls.at(-1).latest.includes('minimumGapLowerBound'),protocol+': The .209 mm insert is rejected and structured radial evidence reaches correction');
   check(await js(`!document.getElementById('ai-chat-proposal').hidden&&document.getElementById('ai-chat-proposal').textContent.includes('Radialspiel-Untergrenze')&&document.getElementById('ai-chat-proposal').textContent.includes('Zwischenhöhen durchgehend geprüft')`),protocol+': Actual chat displays conservative radial bound and continuous height coverage');
   check(await js('window.__cadTest.serialize()')===before&&await js('window.__cadTest.undoDepth()')===undo,protocol+': Both measurement rounds and rejected candidate leave model and Undo exact');
   await click('#ai-chat-preview');await until('window.__cadTest.view.groups.preview.children.length>0');check(await js('window.__cadTest.view.groups.preview.children.length>0'),protocol+': Radial-checked cone is drawn in actual viewport');
   await click('#ai-chat-proposal details summary');await js('window.__cadTest.view.renderReady()');fs.writeFileSync(path.join(directory,'radial-'+protocol+'.png'),(await win.webContents.capturePage()).toPNG());
   await click('#ai-chat-apply');await until(`document.getElementById('ai-chat-proposal').hidden&&!document.getElementById('ai-chat-send').disabled`);await js('window.__cadTest.settled()');check(await js('window.__cadTest.undoDepth()')===undo+1,protocol+': Confirmed radial-checked insert creates one Undo');
   const project=JSON.parse(await js('window.__cadTest.serialize()')),insert=project.nodes.find(n=>n.id!=='housing');check(JSON.stringify(project.nodes[0])===JSON.stringify(JSON.parse(before).nodes[0]),protocol+': Original tapered source remains exact');
   const exported=await js(`(async()=>{const r=await window.__cadTest.controller.exportModel({format:'stl',ids:[${jsLiteral(insert.id)}]});return Array.from(r.data);})()`);fs.writeFileSync(path.join(directory,'radial-'+protocol+'.stl'),Buffer.from(exported));
   check(calls.slice(first).length===4&&fs.statSync(path.join(directory,'radial-'+protocol+'.stl')).size>100,protocol+': Real application exports checked cone with bounded provider calls');
   await js('window.__cadTest.actions.undo();');await js('window.__cadTest.settled()');check(await js('window.__cadTest.serialize()')===before,protocol+': Undo restores exact source after full radial workflow');
  }
  await click('#ai-chat-new');await js(`(async()=>{const t=window.__cadTest,p=t.snapshot();p.nodes=[];await t.controller.open(p);await t.settled();await t.execute({kind:'batch',commands:[{op:'create',type:'box',size:[20,20,10],name:'Vergleichsvorlage'}]});t.select([]);})()`);await js('window.__cadTest.settled()');
  const surfaceBefore=await js('window.__cadTest.serialize()'),surfaceUndo=await js('window.__cadTest.undoDepth()');
  await click('#ai-chat-workshop');await until(`!!document.getElementById('ai-commands')`);
  await js(`(()=>{const t=window.__cadTest,id=t.snapshot().nodes.at(-1).id;document.getElementById('ai-commands').value=JSON.stringify({revision:t.access.scene().revision,label:'Entwurf mit gemessenen Abweichungsstellen',commands:[{op:'create',type:'box',size:[24,20,10],as:'draft'}],checks:[{kind:'surfaceDeviation',target:'$draft',other:id,expected:.01,maxSamples:200},{kind:'solids',target:'$draft',expected:1}]});document.getElementById('ai-check').click();})()`);
  await until(`!!document.querySelector('#ai-result .ai-error')&&window.__cadTest.view.groups.aiErrorMarks.children.length>0`);await click('#modal-close');
  check(await js(`window.__cadTest.view.groups.aiErrorMarks.children[0].userData.aiErrorMarks.segments.length>0`),'Real bidirectional surface measurements create red point and line markers');
  check(await js(`window.__cadTest.view.groups.aiErrorMarks.children[0].userData.aiErrorMarks.rootIds.length===0`),'Localized surface samples do not falsely color an entire part');
  check(await js('window.__cadTest.serialize()')===surfaceBefore&&await js('window.__cadTest.undoDepth()')===surfaceUndo,'Surface error marks preserve confirmed model and Undo');
  for(const [label,width,height]of [['normal',1060,800],['small',800,640]]){win.setSize(width,height);await pause(160);await js('window.__cadTest.view.fit([],{includePreview:true});window.__cadTest.view.renderReady()');check(await js(`(()=>{const b=document.getElementById('cad-ai-preview-banner'),r=b.getBoundingClientRect(),a=document.getElementById('cad-ai-preview-apply').getBoundingClientRect();return !b.hidden&&r.left>=0&&r.right<=innerWidth&&a.width>0&&a.right<=r.right;})()`),'Error preview banner and acceptance fit '+label+' window');fs.writeFileSync(path.join(directory,'surface-error-'+label+'.png'),(await win.webContents.capturePage()).toPNG());}
  await click('#cad-ai-preview-discard');check(await js(`window.__cadTest.view.groups.aiErrorMarks.children.length===0&&window.__cadTest.view.groups.preview.children.length===0`),'Discard removes localized surface markers and draft');
  check(await js('window.__cadTest.serialize()')===surfaceBefore,'Discard after localized error preview preserves exact model');
  checks.push(...await require('./chatgpt-ui-verification.cjs').verifyChatGPTUI(win,{directory}));
  checks.push(...await require('./reasoning-ui-verification.cjs').verifyReasoningUI(win,{directory}));
  checks.push(...await require('./provider-context-verification.cjs').verifyProviderContext(win));
  if(process.env.FORMNARO_VERIFY_FREECAD==='1')checks.push(...await require('./freecad-verification.cjs').verifyFreeCAD(win,{directory}));
  if(process.env.FORMNARO_VERIFY_ANALYSIS==='1')checks.push(...await require('./ai-workspace-verification.cjs').verifyAIWorkspace(win,{directory}));
  if(process.env.FORMNARO_VERIFY_FREECAD_PYTHON==='1')checks.push(...await require('./freecad-python-verification.cjs').verifyFreeCADPython(win,{directory}));
  return {ok:true,checks,providerCalls:calls.length+visualCalls.length,visualReviews:visualCalls.length,nativeBore:true,syntheticProviderOnly:true,analysisAndMeshChecks:true,meshLid:true,aiProgram:true,radialClearance:true,pagedMeasurements:true,cloudRequests:0};
 }catch(error){fs.writeFileSync(path.join(directory,'failed.png'),(await win.webContents.capturePage()).toPNG());throw error;}finally{mock.closeAllConnections();await new Promise(r=>mock.close(r));}
}
module.exports={verifyAIResultChecks};

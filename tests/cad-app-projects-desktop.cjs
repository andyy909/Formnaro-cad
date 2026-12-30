const { jsLiteral } = require('../backend/js-literal.cjs');
const {app,BrowserWindow,session}=require('electron'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const output=path.resolve(process.env.FORMNARO_PROJECTS_OUTPUT||'work/projects-ui'),profile=fs.mkdtempSync((fs.mkdirSync(output,{recursive:true}),path.join(output,'profile-')));
app.setPath('userData',profile);app.setPath('sessionData',profile);
app.whenReady().then(async()=>{
 // No paired tablet or online speech provider in this isolated desktop fixture.
 const {ipcMain}=require('electron');
 ipcMain.handle('cad-tablet:faceSketchRecipients',()=>({ok:true,value:[]}));
 ipcMain.handle('cad-speech:online-status',()=>({ok:true,value:{configured:false,canRemember:false}}));
 const appRoot=path.resolve(process.env.FORMNARO_PROJECTS_APP||'.'),backend=path.join(appRoot,'backend'),directory=path.join(profile,'Projekte'),projectFile=path.join(directory,'Gehäuse ä.ocad'),checks=[],errors=[],external=[];let canceled=true,saveDialogs=0,openDialogs=0;const push=checks.push.bind(checks);checks.push=value=>{console.log(value);return push(value);};
 session.defaultSession.webRequest.onBeforeRequest((d,cb)=>{if(/^https?:/i.test(d.url))external.push(d.url);cb({cancel:/^https?:/i.test(d.url)});});
 const win=new BrowserWindow({show:false,width:1500,height:950,webPreferences:{offscreen:true,contextIsolation:true,sandbox:true,backgroundThrottling:false,preload:path.join(appRoot,'preload.cjs'),additionalArguments:['--formnaro-portable-data']}}),run=code=>win.webContents.executeJavaScript(code);
 require(path.join(backend,'program-storage.cjs')).installProgramStorage(win,{directory:path.join(profile,'Daten'),cadOnly:true});require(path.join(backend,'desktop-ai.cjs')).installDesktopAI(win,{settingsFile:path.join(profile,'Daten/ai-settings.json')});require(path.join(backend,'layouts.cjs')).installLayouts(win,{directory:path.join(profile,'Layouts')});
 const projects=require(path.join(backend,'projects.cjs')).installProjects(win,{directory,dialog:{showSaveDialog:async()=>{saveDialogs++;return canceled?{canceled:true}:{filePath:projectFile};},showOpenDialog:async()=>{openDialogs++;return {filePaths:[projectFile]};}},shell:{openPath:async()=>''}});
 win.webContents.on('console-message',d=>{if(d.level==='error')errors.push(d.message);});const pause=ms=>new Promise(r=>setTimeout(r,ms));
 async function until(code){const start=Date.now();while(Date.now()-start<90000){if(await run(code))return;await pause(80);}throw Error('Timeout: '+code);}
 async function click(selector){const p=await run(`(()=>{const e=document.querySelector(${jsLiteral(selector)});if(!e)throw Error('Missing button');e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);for(const type of ['mouseMove','mouseDown','mouseUp'])win.webContents.sendInputEvent({type,...p,button:'left',clickCount:1});await pause(100);}
 async function screenshot(name){await pause(600);fs.writeFileSync(path.join(output,name),(await win.webContents.capturePage()).toPNG());}
 const timer=setTimeout(()=>app.exit(1),240000);
 try{
  await win.loadFile(path.join(appRoot,process.env.FORMNARO_PROJECTS_ENTRY||'work/cad-v011/native-app/index.html'),{query:{test:'1'}});await until('!!window.__cadTest');await run('window.__cadTest.layoutUI.ready()');
  await run(`(async()=>{const a=window.__cadTest;await a.loadDemo();await a.mutate(p=>{p.name='Gehäuse ä';p.bed=[800,350];p.nodes[0].metadata={notes:'Notiz mit ä'};p.layers[0].name='Meine Teile';});a.view.restoreView({projection:'orthographic',position:[600,-800,650],target:[0,0,10],up:[0,0,1],zoom:.32});a.select([{rootId:a.getModel().nodes[0].id,path:[a.getModel().nodes[0].children[0].id]}]);a.setMode('scale');document.getElementById('snap').value='0.25';document.getElementById('snap').dispatchEvent(new Event('change'));await a.layoutUI.togglePanel('library',false);await a.settled();})()`);
  const grids=await run(`window.__cadTest.view.groups.bed.children.map(l=>({kind:l.userData.gridKind,active:l.userData.activeGrid,count:l.geometry.attributes.position.count}))`);assert.equal(grids.length,4);assert.ok(grids.every(g=>g.active));checks.push('800 × 350 mm uses one finite rectangular grid with fixed spacing');await screenshot('arbeitsflaeche.png');
  await click('[data-action="save"]');assert.equal(fs.existsSync(projectFile),false);assert.equal((await projects.list()).recent.length,0);checks.push('Canceled native project chooser leaves file and recent list unchanged');
  canceled=false;await click('[data-action="save"]');await until('!!window.__cadTest.activeProjectFile()');const saved=JSON.parse(fs.readFileSync(projectFile,'utf8'));assert.equal(saved.nodes[0].children.length,5);assert.equal(saved.workspace.mode,'scale');assert.equal(saved.workspace.selection[0].path.length,1);assert.equal(saved.workspace.view.projection,'orthographic');assert.equal(saved.workspace.snap,.25);assert.equal(saved.workspace.layout.libraryCollapsed,true);assert.equal(saved.nodes[0].metadata.notes,'Notiz mit ä');assert.equal(saved.nodes[0].brep.triangulation,false);checks.push('Native Save retains CAD sources, notes, layers, bed, view, zoom, source selection, mode, snap, quality and layout');
  const dialogs=saveDialogs;await click('[data-action="save"]');assert.equal(saveDialogs,dialogs);await click('[data-action="projects"]');await until('!!document.getElementById("projects-recent")');assert.equal(await run('document.querySelectorAll("#projects-recent .project-file").length'),1);assert.equal(await run('document.querySelectorAll("#projects-files .project-file").length'),1);await screenshot('projekte.png');await click('#modal-close');checks.push('Repeated Save updates current file; Projects lists recents and folder with real native UI buttons');
  await run(`window.__cadTest.mutate(p=>{p.name='Noch nicht gespeichert';})`);await click('[data-action="new"]');await until('!!document.getElementById("project-change-cancel")');await click('#project-change-cancel');assert.equal(await run('window.__cadTest.getModel().name'),'Noch nicht gespeichert');await click('[data-action="new"]');await until('!!document.getElementById("project-change-discard")');await click('#project-change-discard');await until('window.__cadTest.getModel().nodes.length===0');checks.push('Project switching offers Save/Discard/Cancel and cancel preserves current work');
  await click('[data-action="projects"]');await until('!!document.querySelector("#projects-recent .project-file")');await click('#projects-recent .project-file');await until('!document.getElementById("modal").open&&window.__cadTest.getModel().nodes.length===1');await run('window.__cadTest.settled()');
  const restored=await run('window.__cadTest.workspace()');assert.equal(restored.mode,'scale');assert.deepEqual(restored.selection,saved.workspace.selection);assert.deepEqual(restored.layout,saved.workspace.layout);assert.equal(restored.view.projection,'orthographic');assert.ok(Math.abs(restored.view.zoom-saved.workspace.view.zoom)<1e-10);assert.ok(restored.view.position.every((v,k)=>Math.abs(v-saved.workspace.view.position[k])<1e-8));assert.deepEqual(restored.quality,saved.workspace.quality);assert.equal(openDialogs,0);checks.push('Clicking a recent file restores exact saved view and full source selection without another chooser');
  await until('document.getElementById("save-state").textContent==="Gespeichert · lokal"');
  const modelBeforeWorkspace=await run('window.__cadTest.serialize()'),revisionBeforeWorkspace=await run('window.__cadTest.controller.revision()'),undoBeforeWorkspace=await run('window.__cadTest.undoDepth()');
  const workspaceChanges=[
   ['view',`a.view.restoreView({...before.view,position:before.view.position.map((v,k)=>k===0?v+5:v)});`],
   ['selection',`a.select([]);`],
   ['mode',`a.setMode(before.mode==='rotate'?'translate':'rotate');`],
   ['snap',`document.getElementById('snap').value=String(before.snap===1?.25:1);document.getElementById('snap').dispatchEvent(new Event('change'));`],
   ['quality',`await a.setQuality({...before.quality,export:{...before.quality.export,deflection:before.quality.export.deflection*2}});`],
   ['layout',`await a.layoutUI.togglePanel('library',before.layout.libraryCollapsed);`]
  ];
  for(const [index,[name,change]]of workspaceChanges.entries()){
   const before=await run('window.__cadTest.workspace()');await run(`(async()=>{const a=window.__cadTest,before=${jsLiteral(before)};${change}await a.settled();})()`);await until('document.getElementById("save-state").textContent==="Lokal · ohne Cloud"');
   const changed=await run('window.__cadTest.workspace()'),dialogsBefore=openDialogs;await click(`[data-action="${index%2?'open':'new'}"]`);await until('document.getElementById("modal").open&&!!document.getElementById("project-change-cancel")');await click('#project-change-cancel');assert.equal(openDialogs,dialogsBefore);
   const retained=await run('window.__cadTest.workspace()');for(const field of ['selection','mode','snap','quality','layout'])assert.deepEqual(retained[field],changed[field],name+' cancel '+field);assert.ok(retained.view.position.every((v,k)=>Math.abs(v-changed.view.position[k])<1e-8));
   assert.equal(await run('window.__cadTest.serialize()'),modelBeforeWorkspace);assert.equal(await run('window.__cadTest.controller.revision()'),revisionBeforeWorkspace);assert.equal(await run('window.__cadTest.undoDepth()'),undoBeforeWorkspace);
   await run(`(async()=>{const a=window.__cadTest,before=${jsLiteral(before)};await a.setQuality(before.quality);await a.layoutUI.restore(before.layout);a.setMode(before.mode);document.getElementById('snap').value=String(before.snap);document.getElementById('snap').dispatchEvent(new Event('change'));a.select(before.selection);a.view.restoreView(before.view);await a.settled();})()`);await until('document.getElementById("save-state").textContent==="Gespeichert · lokal"');
  }
  checks.push('View, source selection, mode, snap, quality and layout changes protect New/Open; Cancel preserves workspace and native model without Undo');
  await run('window.__cadTest.setMode("rotate")');await click('[data-action="projects"]');await until('!!document.querySelector("#projects-recent .project-file")');await click('#projects-recent .project-file');await until('document.getElementById("modal").open&&!!document.getElementById("project-change-save")');await click('#project-change-save');await until('!document.getElementById("modal").open&&window.__cadTest.workspace().mode==="rotate"');assert.equal(JSON.parse(fs.readFileSync(projectFile,'utf8')).workspace.mode,'rotate');assert.equal(await run('document.getElementById("save-state").textContent'),'Gespeichert · lokal');checks.push('Save-and-switch writes a workspace-only change and restores that exact saved state');
  const recentNames=['Modell B.ocad','Modell C.ocad','Modell D.ocad'];
  const savedBytes=fs.readFileSync(projectFile),recentPaths=recentNames.map(name=>path.join(directory,name));
  for(const file of recentPaths)fs.writeFileSync(file,savedBytes);
  fs.writeFileSync(path.join(directory,'.letzte-projekte.json'),JSON.stringify({version:1,items:
    [projectFile,path.join(directory,'Fehlt.ocad'),...recentPaths].map((file,index)=>({path:file,usedAt:1000-index}))
  }));
  await run('window.__cadTest.requestRecovery()');
  async function restartEmpty(){
   await new Promise(resolve=>{win.webContents.once('did-finish-load',resolve);win.reload();});
   await until('!!window.__cadTest&&!document.getElementById("empty-hint").hidden');
   await run('window.__cadTest.settled()');
   assert.equal(await run('window.__cadTest.getModel().nodes.length'),0);
   assert.equal(await run('window.__cadTest.activeProjectFile()'),null);
  }
  await restartEmpty();
  await until('!!document.querySelector("[data-recent-project]")');
  assert.deepEqual(await run('[...document.querySelectorAll("[data-example]")].map(card=>card.dataset.example)'),['atlas','lathe','robot','vise']);
  assert.deepEqual(await run('[...document.querySelectorAll("[data-recent-project] strong")].map(name=>name.textContent)'),
    [path.basename(projectFile),...recentNames.slice(0,2)]);
  assert(await run('Boolean(document.querySelector("[data-example]").compareDocumentPosition(document.querySelector("[data-recent-project]")) & Node.DOCUMENT_POSITION_FOLLOWING)'));
  assert(await run('!document.querySelector("[data-restore-autosave]").hidden'));
  await screenshot('startseite.png');
  checks.push('Empty restart offers the four examples and the three latest existing models, with autosave as a separate action');
  await click('[data-recent-project]');
  await until('window.__cadTest.activeProjectFile()?.name==="Gehäuse ä.ocad"&&!document.querySelector("#empty-hint:not([hidden])")');
  assert.equal(await run('window.__cadTest.getModel().name'),'Gehäuse ä');
  checks.push('Click opens the most recent saved model');
  await run('(async()=>{const a=window.__cadTest;await a.mutate(p=>{p.name="Nur aus der Autosicherung";});a.view.setView("top");await a.requestRecovery();})()');
  await restartEmpty();
  await until('!document.querySelector("[data-restore-autosave]").hidden');
  await click('[data-restore-autosave]');
  await until('window.__cadTest.getModel().name==="Nur aus der Autosicherung"&&!document.querySelector("[data-restore-autosave]").disabled');
  assert.equal(await run('window.__cadTest.view.viewState().projection'),'orthographic');
  checks.push('The explicit autosave action restores the unsaved model and its view');
  await click('#modal-close');await run(`(async()=>{const a=window.__cadTest,p=a.getModel();delete p.workspace;await a.openFile(new File([JSON.stringify(p)],'existing.ocad'));await a.settled();})()`);checks.push('Existing format-5 projects without workspace still open');
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({ok:true,checks,saveDialogs,openDialogs,errors,external},null,2));console.log(JSON.stringify({ok:true,checks:checks.length,saveDialogs,openDialogs}));clearTimeout(timer);app.exit(0);
 }catch(e){await screenshot('failed.png');fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({ok:false,error:e.message,checks,errors,external},null,2));console.error(e.stack);clearTimeout(timer);app.exit(1);}
});

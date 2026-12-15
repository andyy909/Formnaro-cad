const { jsLiteral } = require('../backend/js-literal.cjs');
// Runs the existing mesh-to-CAD workbench verification in an isolated Electron
// profile. The converter runtime may be set explicitly by the STL acceptance
// entry; the real Functions/menu route stays inside mesh-to-cad-verification.cjs.
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { childOutput, runDesktopTest } = require('./stl-desktop-process.cjs');
const root = path.resolve(__dirname, '..');

function runChild(){
 const {app,BrowserWindow,session,ipcMain}=require('electron'),out=childOutput(),profile=path.join(out,'profile');
 fs.mkdirSync(profile);app.setPath('userData',profile);app.setPath('sessionData',profile);
 app.whenReady().then(async()=>{
  // This isolated workbench has no paired tablets or online speech account.
  ipcMain.handle('cad-tablet:faceSketchRecipients',()=>({ok:true,value:[]}));
  ipcMain.handle('cad-speech:online-status',()=>({ok:true,value:{configured:false,canRemember:false}}));
  const errors=[],external=[],runtime=process.env.FORMNARO_STL_AUTOMATION_RUNTIME||require('../backend/stl-converter.cjs').runtimeDirectory({root}),dialogs=require('../backend/mixed-project-verification.cjs').verificationDialogs(out),win=new BrowserWindow({show:false,width:1500,height:950,webPreferences:{sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false,preload:path.join(root,'preload.cjs'),additionalArguments:['--formnaro-portable-data','--formnaro-error-log','--formnaro-stl-converter']}});
  session.defaultSession.webRequest.onBeforeRequest((details,callback)=>{if(/^https?:/.test(details.url))external.push(details.url);callback({cancel:/^https?:/.test(details.url)});});win.webContents.on('console-message',event=>{if(event.level==='error'&&!/WebGL.*CONTEXT_LOST/.test(event.message))errors.push(event.message);});
  require('../backend/program-storage.cjs').installProgramStorage(win,{directory:path.join(out,'Daten'),cadOnly:true});require('../backend/layouts.cjs').installLayouts(win,{directory:path.join(out,'Layouts')});require('../backend/desktop-ai.cjs').installDesktopAI(win,{settingsFile:path.join(out,'Daten/ai-settings.json')});require('../backend/projects.cjs').installProjects(win,{directory:path.join(out,'Projekte'),dialog:dialogs.projectDialog});require('../backend/files.cjs').installFiles(win,{ipcMain,dialog:dialogs.exportDialog});require('../backend/error-log.cjs').installErrorLog(win,{directory:path.join(out,'errors'),version:require('../package.json').version});require('../backend/app-window.cjs').installAppWindow(win,{entry:path.join(root,'dist/index.html'),query:{test:'1'}});
  const converter=require('../backend/stl-converter.cjs').installStlConverter(win,{directory:runtime,tempRoot:out}),timer=setTimeout(()=>{console.error(JSON.stringify({out,error:'Mesh-to-CAD timeout',errors}));app.exit(1);},1200000);
  try{
   const ready=()=>win.webContents.executeJavaScript(`new Promise((r,j)=>{const start=Date.now(),timer=setInterval(()=>{if(window.__cadTest){clearInterval(timer);r();}else if(window.__cadError||Date.now()-start>60000){clearInterval(timer);j(Error(window.__cadError||'Start timeout'));}},30);})`);
   await win.loadFile(path.join(root,'dist/index.html'),{query:{test:'1'}});await ready();
   const js=code=>win.webContents.executeJavaScript(code),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms)),checks=[],check=(value,name)=>{if(!value)throw Error(name);checks.push(name);};
   const until=async(code,timeout=180000)=>{const start=Date.now();while(Date.now()-start<timeout){if(errors.length)throw Error('Unexpected renderer error: '+errors.at(-1));if(await js(code))return;await pause(40);}throw Error('Timeout: '+code);};
   const realClick=async selector=>{await require('../backend/verification-controls.cjs').revealVerificationControl(win,selector);const point=await js(`(()=>{const e=document.querySelector(${jsLiteral(selector)});if(!e)throw Error('Missing '+${jsLiteral(selector)});e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,top=document.elementFromPoint(x,y);if(e.disabled||!(top===e||e.contains(top)))throw Error('Control not reachable: '+e.textContent);return {x:Math.round(x),y:Math.round(y)};})()`);for(const type of ['mouseMove','mouseDown','mouseUp'])win.webContents.sendInputEvent({type,button:'left',clickCount:1,...point});await pause(60);};
   await js(`(async()=>{const a=window.__cadTest;await a.loadDemo();const p=a.getModel();p.name='Netz-zu-CAD-Prüfung';p.workplane={origin:[300,400,50],orientation:[0,0,Math.sin(Math.PI/8),Math.cos(Math.PI/8)],reference:null};p.folders.push({id:'technical',name:'Technische Teile',layerId:'default',parentId:null,hidden:false,locked:false},{id:'protected',name:'Geschützte Vorlagen',layerId:'default',parentId:null,hidden:false,locked:true});const mesh={verts:[0,0,0,20,0,0,20,15,0,0,15,0,0,0,10,20,0,10,20,15,10,0,15,10],triangles:[0,2,1,0,3,2,4,5,6,4,6,7,0,1,5,0,5,4,1,2,6,1,6,5,2,3,7,2,7,6,3,0,4,3,4,7]},base={kind:'mesh',name:'Affine Netzbox',transform:[-1.2,.1,0,0,.2,.9,.1,0,.1,0,1.1,0,70,-20,8,1],color:'#1c9bba',opacity:.76,layerId:'default',folderId:'technical',metadata:{notes:'Unveränderte Netzquelle'},mesh};p.nodes.push({...base,id:'convert-box'});p.nodes.push({...structuredClone(base),id:'open',name:'Absichtliche Öffnung',mesh:{verts:[0,0,0,10,0,0,0,10,0],triangles:[0,1,2]},transform:[1,0,0,0,0,1,0,0,0,0,1,0,0,65,0,1]});p.nodes.push({...structuredClone(base),id:'locked-reference',kind:'referenceMesh',folderId:'protected',locked:true});await a.controller.open(p);await a.settled();window.__transferOriginals=a.getModel().nodes;window.__transferSource='convert-box';a.select([{rootId:'convert-box',path:[]}]);a.actions.fit();})()`);
   const originals=await js('window.__cadTest.getModel().nodes'),before=await js('window.__cadTest.serialize()'),depth=await js('window.__cadTest.undoDepth()');
   check(originals.length===4,'Synthetic fixture contains four source objects');
   await js(`window.__cadTest.select([{rootId:window.__cadTest.getModel().nodes[0].id,path:[]}])`);check(await js(`document.querySelector('[data-action="mesh-to-cad"]').disabled`),'Mesh to CAD toolbar rejects a CAD selection');await js(`window.__cadTest.select([{rootId:'locked-reference',path:[]}])`);check(await js(`document.querySelector('[data-action="mesh-to-cad"]').disabled`),'Locked reference cannot enter mesh conversion');
   await js(`window.__cadTest.select([{rootId:'convert-box',path:[]}]);window.__cadTest.actions.functions()`);await realClick('[data-native-function="mesh-to-cad"]');await until('window.__cadTest.functionsUI.state()?.regions>0&&!window.__cadTest.functionsUI.state()?.busy');
   check(await js(`document.getElementById('modal-title').textContent==='Netz → CAD-Kopie'&&!!window.__cadTest.functionsUI.state().boundSource`),'Real Functions-card click opens the selected mesh in the existing converter');
   check(await js(`document.getElementById('converter-unit').disabled&&document.getElementById('converter-unit').value==='1'`),'Object conversion fixes millimeters');
   check(await js('window.__cadTest.serialize()')===before&&await js('window.__cadTest.undoDepth()')===depth,'Native analysis preserves all source arrays and history');
   await realClick('#converter-run');await until('window.__cadTest.functionsUI.state()?.hasResult&&!window.__cadTest.functionsUI.state()?.busy');check(await js('window.__cadTest.functionsUI.state().hasResult'),'Real native conversion produces a validated result');
   await realClick('#converter-import');await until('window.__cadTest.functionsUI.state()?.projectPreview&&!window.__cadTest.functionsUI.state()?.busy');check(await js('window.__cadTest.serialize()')===before,'Native CAD import preview changes neither the project nor its Undo history');
   await realClick('#converter-apply');await until('window.__cadTest.getModel().nodes.length===5&&!window.__cadTest.functionsUI.state()?.busy');await js('window.__cadTest.settled()');
   const nodes=await js('window.__cadTest.getModel().nodes'),copy=nodes.at(-1);assert.deepEqual(nodes.slice(0,-1),originals);check(copy.kind==='cad'&&copy.source==='step'&&!copy.mesh&&copy.stats.volume>1000,'Apply creates one independent native CAD body from the selected mesh');check(await js('window.__cadTest.undoDepth()')===depth+1,'Apply commits exactly one Undo transaction');
   if(errors.length||external.length)throw Error(JSON.stringify({errors,external}));
   const crypto=require('node:crypto'),converterPath=path.join(runtime,'Formnaro-Konverter.exe'),result={ok:true,checks,engine:'0.10.0'},payload={...result,errors,external,runtime,converterPath,converterSha256:crypto.createHash('sha256').update(fs.readFileSync(converterPath)).digest('hex'),version:require('../package.json').version,sourceManifest:(await import('../scripts/stl-integration-manifest.mjs')).integrationManifest()};
   fs.writeFileSync(path.join(out,'result.json'),JSON.stringify(payload,null,2));clearTimeout(timer);app.exit(0);
  }catch(error){
   const diagnostic=await win.webContents.executeJavaScript(`(()=>{const a=window.__cadTest;return {phase:window.__converterWorkspacePhase,project:a?.getModel(),converter:a?.functionsUI?.state(),modalText:document.getElementById('modal-body')?.textContent,dom:{unitDisabled:document.getElementById('converter-unit')?.disabled,unitValue:document.getElementById('converter-unit')?.value,unitLabelHidden:document.getElementById('converter-unit')?.closest('label')?.hidden,repairChecked:document.getElementById('converter-repair')?.checked}};})()`).catch(()=>null);if(diagnostic)fs.writeFileSync(path.join(out,'diagnostic.json'),JSON.stringify(diagnostic,null,2));fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({ok:false,error:error.stack,phase:diagnostic?.phase,errors,external},null,2));fs.writeFileSync(path.join(out,'failure.png'),(await win.webContents.capturePage()).toPNG());console.error(JSON.stringify({out,error:error.message,phase:diagnostic?.phase,errors,external}));clearTimeout(timer);app.exit(1);
  }
 });
}

if (process.versions.electron) {
  runChild();
} else {
  const proofPath = process.env.FORMNARO_MESH_TO_CAD_PROOF
    ?? path.join(root, 'work/mesh-to-cad/checks/source-transfer.json');
  process.exitCode = runDesktopTest(__filename, 'formnaro-mesh-to-cad-', proofPath);
}

const fs = require('node:fs');
const path = require('node:path');
const { childOutput, runDesktopTest } = require('./stl-desktop-process.cjs');
const root = path.resolve(__dirname, '..');

function runChild() {
const {app,BrowserWindow,session,ipcMain}=require('electron');
const out=childOutput(),profile=path.join(out,'profile');fs.mkdirSync(profile);app.setPath('userData',profile);app.setPath('sessionData',profile);
app.whenReady().then(async()=>{
 const errors=[],external=[],win=new BrowserWindow({show:false,width:1500,height:950,webPreferences:{sandbox:true,contextIsolation:true,offscreen:true,backgroundThrottling:false,preload:path.join(root,'preload.cjs'),additionalArguments:['--formnaro-portable-data','--formnaro-error-log','--formnaro-stl-converter']}}),proof=require('../backend/converter-workspace-verification.cjs'),dialogs=proof.verificationDialogs(out);
 session.defaultSession.webRequest.onBeforeRequest((d,cb)=>{if(/^https?:/.test(d.url))external.push(d.url);cb({cancel:/^https?:/.test(d.url)});});win.webContents.on('console-message',e=>{if(e.level==='error'&&!/WebGL.*CONTEXT_LOST/.test(e.message))errors.push(e.message);});
 require('../backend/program-storage.cjs').installProgramStorage(win,{directory:path.join(out,'Daten'),cadOnly:true});require('../backend/layouts.cjs').installLayouts(win,{directory:path.join(out,'Layouts')});require('../backend/desktop-ai.cjs').installDesktopAI(win,{settingsFile:path.join(out,'Daten/ai-settings.json')});require('../backend/projects.cjs').installProjects(win,{directory:path.join(out,'Projekte'),dialog:dialogs.projectDialog});require('../backend/files.cjs').installFiles(win,{ipcMain,dialog:dialogs.exportDialog});require('../backend/error-log.cjs').installErrorLog(win,{directory:path.join(out,'errors'),version:require('../package.json').version});require('../backend/app-window.cjs').installAppWindow(win,{entry:path.join(root,'dist/index.html'),query:{test:'1'}});
 const runtime=process.env.FORMNARO_STL_AUTOMATION_RUNTIME||path.join(root,'converter/runtime-v010'),converter=require('../backend/stl-converter.cjs').installStlConverter(win,{directory:runtime,tempRoot:out});
 const timer=setTimeout(()=>{console.error(JSON.stringify({out,error:'Converter workspace timeout',errors}));app.exit(1);},1200000);
 try{
  await win.loadFile(path.join(root,'dist/index.html'),{query:{test:'1'}});await win.webContents.executeJavaScript(`new Promise((r,j)=>{const start=Date.now(),timer=setInterval(()=>{if(window.__cadTest){clearInterval(timer);r();}else if(window.__cadError||Date.now()-start>60000){clearInterval(timer);j(Error(window.__cadError||'Start timeout'));}},30);})`);
  const result=await proof.verifyConverterWorkspace(win,app,{directory:out,files:dialogs.files,converter,runtime,fixtures:path.join(root,'converter/examples')});if(errors.length||external.length)throw Error(JSON.stringify({errors,external}));
  const report={...result,errors,external,runtime,version:require('../package.json').version,sourceManifest:(await import('../scripts/stl-integration-manifest.mjs')).integrationManifest()};fs.writeFileSync(path.join(out,'result.json'),JSON.stringify(report,null,2));clearTimeout(timer);app.exit(0);
 }catch(error){
  const diagnostic=await win.webContents.executeJavaScript(`(()=>{const a=window.__cadTest;return {phase:window.__converterWorkspacePhase,project:a?.getModel(),workspace:a?.workspace(),meshTools:a?.meshTools?.state(),extra:a?.meshExtras?.state(),converter:a?.functionsUI?.state(),modalText:document.getElementById('modal-body')?.textContent,workplane:a?.workplaneState?.()};})()`).catch(()=>null);if(diagnostic)fs.writeFileSync(path.join(out,'diagnostic.json'),JSON.stringify(diagnostic,null,2));fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({ok:false,error:error.stack,phase:diagnostic?.phase,errors,external},null,2));fs.writeFileSync(path.join(out,'failure.png'),(await win.webContents.capturePage()).toPNG());console.error(JSON.stringify({out,error:error.message,phase:diagnostic?.phase,errors,external}));clearTimeout(timer);app.exit(1);
 }
});
}

if (process.versions.electron) {
  runChild();
} else {
  const proofPath = process.env.FORMNARO_CONVERTER_PROOF
    ?? path.join(root, 'work/converter-workspace/checks/source-ui.json');
  process.exitCode = runDesktopTest(__filename, 'formnaro-converter-workspace-', proofPath);
}

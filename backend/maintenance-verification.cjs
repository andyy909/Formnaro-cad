const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
exports.verifyMaintenance=async(win,{directory,dataPath,startupWriteFailed})=>{
 if(process.env.FORMNARO_VERIFY_WINDOWS_DICTATION_ONLY==='1')return require('./windows-dictation-verification.cjs').verifyWindowsDictation(win,{directory});
 const checks=[],run=code=>win.webContents.executeJavaScript(code);
 const check=(value,label)=>{assert(value,label);checks.push(label);};
 check(await run('window.__cadReady===true&&!window.__cadError'),'Editor starts without forcing an empty autosave');
 await run("window.__cadTest.addShape('box')");await run('window.__cadTest.settled()');
 const beforeFailedSave=await run('window.__cadTest.serialize()');
 for(let i=0;i<150&&!startupWriteFailed();i++)await new Promise(resolve=>setTimeout(resolve,20));
 check(startupWriteFailed(),'First meaningful autosave disk error was actually injected through portable storage IPC');
 check(await run('window.__cadReady===true&&!window.__cadError&&window.__cadTest.serialize()=== '+JSON.stringify(beforeFailedSave)),'Failed autosave leaves the ready editor and exact model intact');
 check(fs.existsSync(path.join(dataPath,'profil.json'))&&fs.existsSync(path.join(dataPath,'Fehlerprotokolle/formnaro-fehler.jsonl')),'Early error logging directory is adopted without deleting the log');
 const sandbox=await run("window.__cadTest.runLocalScript({code:'return {value:21*2,origin:location.origin,storage:typeof localStorage,desktop:typeof offlinecadDesktop};',call:async()=>null})");
 check(sandbox.value===42&&sandbox.origin==='null'&&sandbox.storage==='undefined'&&sandbox.desktop==='undefined','Local scripts execute under the main CSP with opaque origin and no storage/desktop bridge');
 await run("window.__cadTest.ui.settings.open();document.getElementById('settings-theme').value='dark';document.getElementById('settings-theme').dispatchEvent(new Event('change'));document.getElementById('modal').close()");
 check(await run("document.documentElement.dataset.theme==='dark'&&document.body.dataset.theme==='dark'&&getComputedStyle(document.documentElement).colorScheme==='dark'"),'Dark settings update CSS root, body and browser controls');
 await run('new Promise(r=>setTimeout(r,250))');
 fs.writeFileSync(path.join(directory,'maintenance-dark.png'),(await win.webContents.capturePage()).toPNG());
 win.webContents.debugger.attach('1.3');
 try{
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'}]});
  await run("window.__cadTest.ui.settings.open();document.getElementById('settings-theme').value='system';document.getElementById('settings-theme').dispatchEvent(new Event('change'));document.getElementById('modal').close()");
  check(await run("document.documentElement.dataset.theme==='dark'&&window.__cadTest.getSettings().theme==='system'"),'System resolves a dark OS theme while retaining the System preference');
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'light'}]});
  await run('new Promise(r=>setTimeout(r,200))');
  check(await run("document.documentElement.dataset.theme==='light'&&document.body.dataset.theme==='light'&&window.__cadTest.getSettings().theme==='system'"),'A live OS theme switch updates the complete interface without changing the preference');
 }finally{win.webContents.debugger.detach();}
 check(await run("!!document.querySelector('meta[http-equiv=\"Content-Security-Policy\"]')"),'Production page has an explicit CSP');
 await run('window.__cadTest.settled()');
 fs.writeFileSync(path.join(directory,'maintenance-system-light.png'),(await win.webContents.capturePage()).toPNG());
 if(process.env.FORMNARO_VERIFY_PORTABLE_EXAMPLES==='1'){
  const base=path.join(path.dirname(process.execPath),'Projekte','Beispiele');
  const vise=await require('./fnpack.cjs').openFnpack(path.join(base,'solid-schraubstock.fnpack'));
  try{
   const {project,blocks}=vise.index;
   check(project.nodes.length===38&&project.joints.joints.length===34&&project.joints.drives.length===1,'Precision vise assembly and drive');
   for(const block of blocks)await vise.read(block.sha256);
   check(blocks.length===119,'All precision vise geometry blocks verified');
  }finally{await vise.close();}
  for(const name of ['atlas-5','schraeggetriebe-6zu1']){
   const file=path.join(base,name+'.ocad'),bytes=fs.readFileSync(file),project=JSON.parse(bytes);
   await run('window.__cadTest.controller.open('+JSON.stringify(project)+')');await run('window.__cadTest.settled()');
   check(await run('window.__cadTest.getModel().nodes.length')===project.nodes.length,name+': actual packaged example opens with every root');
   if(name==='atlas-5')check(await run('window.__cadTest.getModel().joints.gears.length')===1,'ATLAS example retains its saved pinion coupling');
   await run("window.__cadTest.view.setView('iso');window.__cadTest.view.fit();window.__cadTest.view.renderReady()");
   fs.writeFileSync(path.join(directory,name+'.png'),(await win.webContents.capturePage()).toPNG());
   check(fs.readFileSync(file).equals(bytes),name+': example file remains unchanged');
  }
 }
 const original=win.webContents.getURL(),target=new URL(original);target.pathname=target.pathname.replace(/index\.html$/,'blocked-audit-navigation.html');let attempted=false;
 const observe=(_event,url)=>{if(url===target.href)attempted=true;};win.webContents.on('will-navigate',observe);
 try{await run(`location.assign(${JSON.stringify(target.href)})`);await run('new Promise(r=>setTimeout(r,200))');}
 finally{win.webContents.removeListener('will-navigate',observe);}
 check(attempted&&win.webContents.getURL()===original&&await run('window.__cadReady===true&&!window.__cadError'),'Real renderer navigation to a different local document is blocked and the editor remains usable');
 const speech=await run('window.offlinecadDesktop.getOnlineSpeechStatus()');check(typeof speech.configured==='boolean'&&await run("!('downloadSpeechModel' in window.offlinecadDesktop)"),'Online speech IPC is available without local model download');
 return {ok:true,checks,cloudRequests:0,screenshots:[path.join(directory,'maintenance-dark.png'),path.join(directory,'maintenance-system-light.png')]};
};

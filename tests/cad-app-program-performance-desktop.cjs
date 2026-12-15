const {app,BrowserWindow,session}=require('electron'),fs=require('node:fs'),path=require('node:path');
const output=path.resolve('work/cad-program-performance',process.env.FORMNARO_PROGRAM_LABEL||'current');fs.mkdirSync(output,{recursive:true});const profile=fs.mkdtempSync(path.join(output,'profile-'));app.setPath('userData',profile);app.setPath('sessionData',profile);
app.whenReady().then(async()=>{
 const errors=[],external=[],results=[];session.defaultSession.webRequest.onBeforeRequest((d,cb)=>{if(/^https?:/i.test(d.url)){external.push(d.url);cb({cancel:true});}else cb({});});
 const win=new BrowserWindow({show:false,width:1440,height:1000,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}}),run=code=>win.webContents.executeJavaScript(code);win.webContents.on('console-message',d=>{if(d.level==='error')errors.push(d.message);});
 try{
  await win.loadFile(path.resolve(process.env.FORMNARO_PROGRAM_ENTRY||'work/cad-v011/native-app/index.html'),{query:{test:'1'}});
  await run(`new Promise((resolve,reject)=>{const start=performance.now(),t=setInterval(()=>{if(window.__cadTest){clearInterval(t);resolve();}else if(window.__cadError||performance.now()-start>60000){clearInterval(t);reject(Error(window.__cadError||'Timeout'));}},20);})`);
  const result=await run(`(async()=>{
   const a=window.__cadTest,check=(ok,text)=>{if(!ok)throw Error(text);},results=[],counts={};
   for(const [object,names]of [[a.controller,['snapshot','describe','display']],[a.ui,['refresh']]])for(const name of names){const original=object[name];object[name]=function(...args){counts[name]=(counts[name]??0)+1;return original.apply(this,args);};}
   // Record actual worker reads, including partial ones and history cache hits.
   const post=Worker.prototype.postMessage;
   Worker.prototype.postMessage=function(message,...args){
    const r=message?.request;
    if(r?.job==='query'&&r.query?.kind==='scene') (counts.scenes??=[]).push(r.sceneRootIds??null);
    if(r?.job==='display') (counts.displays??=[]).push(r.ids??null);
    return post.call(this,message,...args);
   };
   const save=a.storage.setItem;
   a.storage.setItem=function(key,value){
    if(/^offlinecad-autosave-v[78]$/.test(key)) counts.autosaves=(counts.autosaves??0)+1;
    return save.call(this,key,value);
   };
   // Recovery is delayed until the workspace has been idle for a second.
   // Keep the idle wait out of the measured editing time.
   async function verifySaved(row){
    const start=performance.now();
    while(!counts.autosaves && performance.now()-start<6000) await new Promise(r=>setTimeout(r,50));
    await new Promise(r=>setTimeout(r,600));
    check(counts.autosaves===1,'Expected one idle autosave after '+row.name+', got '+(counts.autosaves??0));
    const saved=JSON.parse(a.storage.getItem('offlinecad-autosave-v8')??a.storage.getItem('offlinecad-autosave-v7'));
    check(JSON.stringify(saved.nodes)===JSON.stringify(JSON.parse(a.serialize()).nodes),'Stale recovery after '+row.name);
    row.counts.autosaves=counts.autosaves;
    check(a.getScene().revision===a.controller.revision(),'Stale scene after '+row.name);
   }
   const measured=async(name,action)=>{for(const key of Object.keys(counts))delete counts[key];const start=performance.now();await action();await a.settled();const row={name,ms:performance.now()-start,counts:{...counts}};results.push(row);return row;};
   await a.resetProject();await a.execute({kind:'batch',commands:Array.from({length:180},(_,i)=>({op:'create',type:'box',size:[4,4,4],pos:[(i%15-7)*10,(Math.floor(i/15)-6)*10,2],name:'Teil '+i}))});a.select([]);await a.settled();
   const targets=a.getModel().nodes.map(n=>({rootId:n.id,path:[]})),before=a.serialize(),library=[...document.querySelectorAll('#shape-library .shape-tile')],tree=[...document.querySelectorAll('#object-list .object-item')],geometry=new Map(a.view.groups.bodies.children.map(mesh=>[mesh.userData.rootId,mesh.geometry]));
   const selection=await measured('select-180',()=>a.select(targets));check((selection.counts.snapshot??0)<5,'Selection repeatedly copies confirmed model');check(a.selection().length===180&&a.serialize()===before,'Selection model isolation');check(library.every((node,i)=>node===document.querySelectorAll('#shape-library .shape-tile')[i]),'Library rebuilt for selection');check(tree.every((node,i)=>node===document.querySelectorAll('#object-list .object-item')[i]),'Tree rebuilt for selection');check(document.querySelectorAll('#object-list .object-item.selected').length===180,'Tree selected classes');
   a.select([targets[0]]);const firstRow=[...document.querySelectorAll('#object-list [data-root-id]')].find(node=>node.dataset.rootId===targets[0].rootId);
   const moved=await measured('move-one-of-180',()=>a.execute({kind:'batch',commands:[{op:'transform',target:targets[0],translate:[1,0,0],space:'world'}]}));await verifySaved(moved);
   for(const key of ['scenes','displays'])check(JSON.stringify(moved.counts[key])===JSON.stringify([[targets[0].rootId]]),'Expected only one moved root in '+key);
   check(a.view.groups.bodies.children.every(mesh=>geometry.get(mesh.userData.rootId)===mesh.geometry),'Unchanged native display geometry not reused');check(a.view.cacheState().created===0&&a.view.cacheState().reused===180,'Incremental display counters');check(document.querySelector('[data-root-id="'+targets[0].rootId+'"]')===firstRow,'Placement rebuilt tree row');
   const changed=a.serialize();for(const name of ['undo','redo']){const row=await measured(name,()=>a.actions[name]());await verifySaved(row);check(!row.counts.scenes&&!row.counts.displays,'History must restore the verified view on '+name);check(a.serialize()===(name==='undo'?before:changed),'Exact '+name);}
   for(const name of ['refresh-unchanged','quality-unchanged']){const row=await measured(name,()=>name==='quality-unchanged'?a.setQuality(a.getQuality()):a.refresh());check(!row.counts.autosaves&&!row.counts.display&&!row.counts.describe&&!row.counts.scenes&&!row.counts.displays,'Unchanged operation recalculated or saved');}
   const encoded=a.serialize(),row=await measured('open-180',()=>a.openFile(new File([before],'fixture.ocad',{type:'application/json'})));await verifySaved(row);check((row.counts.scenes?.length??0)<=1&&(row.counts.displays?.length??0)<=1,'Duplicate open refresh');check(a.serialize()===before,'Open changed source model');
   const meshes=[...a.view.groups.bodies.children],candidate=await a.controller.display(a.getModel());a.view.validateDisplay(candidate,a.getModel());check(a.view.groups.bodies.children.every((mesh,i)=>mesh===meshes[i]),'Validation detached original meshes');
   let failed=false;try{a.view.validateDisplay({meshes:[{id:targets[0].rootId,kind:'cad',transform:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],mesh:{vertices:[NaN,0,0],triangles:[0,0,0],normals:[0,0,1],faceGroups:[0,3,1]}}]},a.getModel());}catch{failed=true;}check(failed,'Invalid staged display accepted');check(a.view.groups.bodies.children.every((mesh,i)=>mesh===meshes[i])&&a.serialize()===before,'Failed validation altered live scene/model');
   await a.loadDemo();await a.settled();const plate=a.serialize();await measured('duplicate-group',()=>a.duplicate());await a.actions.undo();check(a.serialize()===plate,'Duplicate Undo source identity');
   return {ok:true,results,cache:a.view.cacheState(),checks:['Selection isolation and snapshot count','Stable tree/library DOM','Incremental live geometry','Single autosave per revision','Undo/Redo/Open exact','Unchanged refresh and quality','Atomic display failure','Independent duplicate Undo']};
  })()`);
  results.push(...result.results);if(errors.length||external.length)throw Error(JSON.stringify({errors,external}));fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({...result,errors,external},null,2));console.log(JSON.stringify(result));app.exit(0);
 }catch(error){fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({ok:false,error:error.message,results,errors,external},null,2));console.error(error.stack);app.exit(1);}
});

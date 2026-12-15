const { jsLiteral } = require('../backend/js-literal.cjs');
const {app,BrowserWindow,ipcMain}=require('electron'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),asar=path.resolve(process.argv[2]),out=path.join(root,'work/roles-ui-'+Date.now());
fs.mkdirSync(out,{recursive:true});process.env.FORMNARO_DIAGNOSTIC_HOME=path.join(out,'app');process.argv.push('--formnaro-diagnostics');app.setPath('appData',path.join(out,'profile'));app.setPath('userData',path.join(out,'profile/offlinecad'));app.setAppPath(asar);
const pause=ms=>new Promise(r=>setTimeout(r,ms));
app.on('browser-window-created',(_event,w)=>{w.setFocusable(false);w.webContents.setBackgroundThrottling(false);w.hide();});
app.whenReady().then(async()=>{let win;try{
 for(let i=0;i<180;i++){win=BrowserWindow.getAllWindows().find(w=>!w.isDestroyed());if(win&&await win.webContents.executeJavaScript('!!window.__cadReady').catch(()=>false))break;await pause(500);}
 assert.ok(win&&await win.webContents.executeJavaScript('!!window.__cadReady'));
 const A='https://api.deepseek.com',B='https://api.openai.com',C='chatgpt',revision='0123456789abcdef',profiles={
  [A]:{key:'fixture-modeler',config:{baseUrl:A,model:'deepseek-flash',protocol:'responses'}},
  [B]:{key:'fixture-api',config:{baseUrl:B+'/v1',model:'gpt-6-luna',protocol:'responses'}},
  [C]:{key:'',config:{baseUrl:B+'/v1',authMode:'chatgpt',model:'gpt-6.1-sol',protocol:'responses'}}
 },calls=[],directory=path.join(out,'results');fs.mkdirSync(directory);
 const choices=c=>c.baseUrl.includes('deepseek')?['deepseek-flash','deepseek-v4-pro']:['gpt-6-luna','gpt-6.1-sol'];
 const runner=require(asar+'/backend/ai-diagnostics.cjs').createDiagnostics({app,directory,credentials:()=>profiles[A],connections:{connection:id=>profiles[id],providers:()=>Object.entries(profiles).map(([id,p])=>({id,label:id===C?'ChatGPT-Konto':new URL(p.config.baseUrl).host,model:p.config.model,authMode:p.config.authMode??'api-key',hasKey:true,configured:true})),credential:async(c,key)=>c.authMode==='chatgpt'?'fixture-account':key,catalog:async({config})=>({hasKey:true,availableModelIds:choices(config),models:choices(config).map(id=>({id,name:id,vision:true,reasoningEfforts:config.baseUrl.includes('deepseek')?['low','high','max']:['low','medium','high','max']}))})},onEvent:e=>{if(!win.isDestroyed())win.webContents.send('cad-ai:diagnostic-event',e);},provider:{testConnection:async()=>({models:['deepseek-flash']}),completeModel:async(c,key,e)=>{
  const role=e.system.includes('third Formnaro lab agent')?'reviewer':e.system.includes('independent Formnaro experiment supervisor')?'supervisor':'modeler';calls.push({role,model:c.model,authMode:c.authMode,effort:e.effort,key});e.onDiagnostic?.({type:'request',body:{model:c.model}});
  const result=role==='modeler'?{tool:'offlinecad_preview',arguments:{revision,commands:[{op:'create',type:'box',size:[1,2,3]}]}}:role==='supervisor'?{verdict:'continue',reasonCode:'none',confidence:.8,explanation:'Vorschlag formal gültig.',evidence:'Lokales Schema'}:{summary:'Drei getrennte Rollen erfolgreich geprüft.',findings:[],nextChecks:['Echten Modellvergleich gesondert ausführen.']};
  return {text:JSON.stringify(result),data:{model:c.model,usage:{input_tokens:100,output_tokens:10,input_tokens_details:{cached_tokens:0}}}};
 }},openChild:()=>({call:async(method)=>{if(method==='setup')return {scene:{revision,objects:[],selectionTargets:[]},context:{},validationContext:(await import('../src/cad-ai-context.js')).cadAIContext(),project:{nodes:[]}};if(method==='capture')return 'data:image/png;base64,AQID';return {};},cancel(){},close:async()=>({code:0,signal:null})})});
 const developmentCalls=[],developmentRecords=[];
 const uiState=()=>{const result=runner.state();return {...result,records:[...result.records,...developmentRecords]};};
 ipcMain.removeHandler('cad-ai:diagnostics');ipcMain.handle('cad-ai:diagnostics',async(_event,args)=>{
  if(args.action==='start'&&args.plan.name.startsWith('Entwicklungscheck · ')){
   const {plan}=args,effort=plan.efforts[0];
   developmentCalls.push({effort,ids:plan.caseIds,model:plan.roles.modeler.model,deferReview:args.deferReview,monitor:plan.monitor.mode});
   for(const [index,caseId] of plan.caseIds.entries()){
    const passed=effort==='max'||(effort==='high'?index>0:index>2);
    developmentRecords.push({id:effort+'-'+caseId,spec:{caseId,effort,seriesName:plan.name,workflow:'practice'},status:effort==='low'&&index===2?'needs-input':'completed',cleanExit:true,
     modelIdentity:{exactMatch:true,requested:plan.roles.modeler.model},events:[{type:'usage',returnedModel:plan.roles.modeler.model},{type:'finished'}],verification:{passed}});
   }
   return {ok:true,value:uiState()};
  }
  const methods={state:uiState,read:()=>developmentRecords.find(r=>r.id===args.id)??runner.read(args.id),labPreview:()=>runner.labPreview(args.plan),labRoleCatalog:()=>runner.labRoleCatalog(args),labRoleSave:()=>runner.labRoleSave(args),labReview:()=>runner.labReview(args),labReviewerSettings:()=>runner.labReviewerSettings(args.enabled),start:()=>runner.start(args)};
  if(!methods[args.action])throw Error('Unexpected action '+args.action);try{return {ok:true,value:await methods[args.action]()};}catch(e){return {ok:false,error:e.message};}
 });
 const js=s=>win.webContents.executeJavaScript(s),until=async(fn,label)=>{for(let i=0;i<120;i++){if(await fn())return;await pause(100);}throw Error('Timeout: '+label);};
 await js("document.querySelector('#ai-diagnostic-open').click()");await until(()=>js("document.querySelectorAll('[data-lab-role] select').length===9&&!document.querySelector('[data-run]').disabled"),'role controls ready');
 const hasValidPractice=()=>js("!document.querySelector('[data-run]').disabled && document.querySelector('[data-plan-count]').textContent.includes('isolierte Versuche')");
 assert.equal(await js("document.querySelector('[data-pane=plan]').dataset.labView"),'simple');
 assert.equal(await js("document.querySelectorAll('[data-quick-plans] button').length"),4);
 await js("Array.from(document.querySelectorAll('[data-quick-plans] button')).find(b=>b.textContent.startsWith('Entwicklungscheck')).click()");
 await until(()=>js("document.querySelector('[data-quick-details]').textContent.includes('15 auf Low')&&!document.querySelector('[data-run]').disabled"),'development check ready');
 assert.equal(developmentCalls.length,0);
 assert.equal(await js("document.querySelector('[data-campaign]').hidden"),true);
 assert.equal(await js("document.querySelector('[data-development-max]').checked"),false);
 await js("document.querySelector('[data-development-max]').click()");
 await js("document.querySelector('[data-run]').click()");
 await until(()=>js("!document.querySelector('[data-pane=results]').hidden&&document.querySelector('[data-development-results]').textContent.includes('Erste bestandene Stufe')"),'development results');
 assert.deepEqual(developmentCalls.map(call=>[call.effort,call.ids.length]),[['low',15],['high',2],['max',1]]);
 assert.deepEqual(developmentCalls.slice(1).map(call=>call.ids),[['thread','drill'],['thread']]);
 assert.ok(developmentCalls.every(call=>call.model==='deepseek-flash'&&call.deferReview&&call.monitor==='off'));
 assert.equal(runner.state().lab.reviewer.enabled,true);
 await js("Array.from(document.querySelectorAll('[data-development-results] button')).find(b=>b.textContent==='Low-Gegenprobe vorbereiten').click()");
 await until(()=>js("document.querySelector('[data-quick-details]').textContent.includes('2 isolierte Versuche')&&!document.querySelector('[data-run]').disabled"),'Low control preview');
 assert.equal(developmentCalls.length,3);

 developmentRecords.splice(0);
 await js("document.querySelector('[data-tab=plan]').click()");

 await js("document.querySelector('[data-advanced-view]').click()");
 await js("Array.from(document.querySelectorAll('[data-presets] button')).find(b=>b.textContent==='Kleiner Pilot').click()");
 await until(hasValidPractice,'advanced pilot ready');
 await js("document.querySelector('[data-cases] input[value=practice-01]').click()");
 await until(()=>js("document.querySelector('[data-plan-count]').textContent.includes('Funktionstests benötigen')"),'incompatible practice task rejected');
 const campaignState=runner.state();
 campaignState.lab.campaign={id:'older',phase:'Älterer Automatiklauf',status:'blocked',error:'Alte Rückmeldung',phases:[]};
 win.webContents.send('cad-ai:diagnostic-event',{type:'state',state:campaignState});
 await pause(150);
 assert.match(await js("document.querySelector('[data-status]').textContent"),/Funktionstests benötigen/);
 assert.equal(await js("document.querySelector('[data-run]').disabled"),true);
 await js("Array.from(document.querySelectorAll('[data-presets] button')).find(b=>b.textContent==='30 Übungsfunktionen').click()");
 await until(hasValidPractice,'compatible practice preset ready');
 assert.doesNotMatch(await js("document.querySelector('[data-status]').textContent"),/Funktionstests benötigen/);
 await js("Array.from(document.querySelectorAll('[data-presets] button')).find(b=>b.textContent==='Kleiner Pilot').click()");
 await until(hasValidPractice,'pilot preset restored');
 const choose=async(role,field,value)=>{await js(`(()=>{const e=document.querySelector('[data-lab-role=${role}] [data-role-field=${field}]');e.value=${jsLiteral(value)};e.dispatchEvent(new Event('change',{bubbles:true}));})()`);await until(()=>js(`!document.querySelector('[data-lab-role=${role}] [data-role-field=model]').disabled`),role+' ready');await pause(200);};
 await choose('modeler','provider',B);await choose('modeler','model','gpt-6.1-sol');await choose('modeler','effort','medium');
 await choose('supervisor','provider',C);await choose('supervisor','effort','low');
 await choose('reviewer','provider',A);await choose('reviewer','model','deepseek-v4-pro');await choose('reviewer','effort','high');
 const selections=runner.state().lab.roles.selections;assert.equal(selections.modeler.model,'gpt-6.1-sol');assert.equal(selections.modeler.effort,'medium');assert.equal(selections.supervisor.providerId,C);assert.equal(selections.reviewer.model,'deepseek-v4-pro');assert.equal(profiles[A].config.model,'deepseek-flash');assert.equal(calls.length,0);
 const p=require(asar+'/backend/ai-test-lab-plan.cjs').preset();Object.assign(p,{name:'Rollenprüfung',caseIds:['drill'],variants:['A'],roles:selections});
 await js(`document.querySelector('[data-plan-json]').value=${jsLiteral(JSON.stringify(p))};document.querySelector('[data-import-plan]').click()`);await until(()=>js("!document.querySelector('[data-run]').disabled && document.querySelector('[data-name]').value==='Rollenprüfung' && document.querySelector('[data-plan-count]').textContent.startsWith('1 isolierte')"),'imported plan ready');
 await js("document.querySelector('[data-run]').click()");await until(()=>runner.state().lab.reviewer.reviews.some(r=>r.status==='completed'),'review complete');await pause(500);
 assert.deepEqual(calls.map(c=>[c.role,c.model,c.key]),[['modeler','gpt-6.1-sol','fixture-api'],['supervisor','gpt-6.1-sol','fixture-account'],['reviewer','deepseek-v4-pro','fixture-modeler']]);
 assert.equal(runner.state().records.length,1);assert.equal(runner.state().records[0].spec.effort,'medium');
 await js("document.querySelector('[data-follow]').checked=false;document.querySelector('[data-tab=plan]').click()");await pause(400);fs.writeFileSync(path.join(out,'Rollenwahl.png'),(await win.webContents.capturePage()).toPNG());
 await js("document.querySelector('[data-lab-role=modeler]').scrollIntoView({block:'center'})");await pause(250);fs.writeFileSync(path.join(out,'Modellieragent.png'),(await win.webContents.capturePage()).toPNG());await js("document.querySelector('[data-lab-role=reviewer]').scrollIntoView({block:'center'})");await pause(250);fs.writeFileSync(path.join(out,'Abschlussauswerter.png'),(await win.webContents.capturePage()).toPNG());
 const geometry=await js("(()=>{const r=document.querySelector('#ai-diagnostics');return {overflow:r.scrollWidth>r.clientWidth,roles:[...r.querySelectorAll('[data-lab-role]')].map(e=>({role:e.dataset.labRole,selects:e.querySelectorAll('select').length}))};})()");assert.equal(geometry.overflow,false);assert.equal(geometry.roles.length,3);
 await js("document.querySelector('#ai-diagnostics [data-close]').click();document.querySelector('#ai-diagnostic-open').click()");await pause(400);assert.equal(await js("document.querySelector('[data-lab-role=modeler] [data-role-field=model]').value"),'gpt-6.1-sol');
 fs.writeFileSync(path.join(out,'result.json'),JSON.stringify({passed:true,cloudRequests:0,calls:calls.map(({key,...c})=>c),geometry,selections,checks:['nine role selectors','three independent providers','supported model efforts','no chat-profile switch','fixed effort creates one condition','actual modeler/monitor/reviewer lifecycle','separate keys kept private','selection retained on reopen']},null,2));
 const closed=new Promise(r=>win.once('closed',r));win.close();await Promise.race([closed,pause(10000).then(()=>{throw Error('Window close timeout');})]);console.log(JSON.stringify({passed:true,out}));app.quit();
 }catch(error){fs.writeFileSync(path.join(out,'error.json'),JSON.stringify({message:error.message,stack:error.stack},null,2));console.error(error.message);app.exit(1);}});
require(asar+'/electron.cjs');

const { jsLiteral } = require('../backend/js-literal.cjs');
const {app,BrowserWindow,session}=require('electron');
const fs=require('node:fs'),path=require('node:path');
const output=path.resolve(__dirname,'../work/cad-selection',process.env.FORMNARO_SELECTION_LABEL||'current');fs.mkdirSync(output,{recursive:true});
const profile=fs.mkdtempSync(path.join(output,'profile-'));app.setPath('userData',profile);app.setPath('sessionData',profile);
app.whenReady().then(async()=>{
 const errors=[],external=[],checks=[];session.defaultSession.webRequest.onBeforeRequest((d,cb)=>{if(/^https?:/i.test(d.url)){external.push(d.url);cb({cancel:true});}else cb({});});
 const win=new BrowserWindow({show:false,width:1500,height:950,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false}}),run=code=>win.webContents.executeJavaScript(code);win.webContents.debugger.attach('1.3');win.webContents.on('console-message',d=>{if(d.level==='error')errors.push(d.message);});
 let pressed=false;async function mouse(type,p,shift=false){if(type==='mousePressed')pressed=true;if(type==='mouseReleased')pressed=false;await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type,x:p.x,y:p.y,button:pressed||type==='mouseReleased'?'left':'none',buttons:pressed?1:0,clickCount:1,modifiers:shift?8:0});}
 async function point(p){return run(`window.__cadTest.projectPoint(${jsLiteral(p)})`);}
 async function drag(start,end,shift=false,expected=2){const p=await point(start),q=await point(end);await mouse('mouseMoved',p,shift);await mouse('mousePressed',p,shift);await mouse('mouseMoved',q,shift);await run(`(()=>{const a=window.__cadTest;if(a.selection().length!==${jsLiteral(expected)})throw Error('Live selection count '+a.selection().length+' expected ${jsLiteral(expected)}');})()`);if(!checks.length){await run('(async()=>{await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);})()');await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});fs.writeFileSync(path.join(output,'partial-selection.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());}await mouse('mouseReleased',q,shift);await run(`(()=>{const a=window.__cadTest;if(a.selection().length!==${jsLiteral(expected)})throw Error('Final selection count');if(a.serialize()!==window.before.model||a.undoDepth()!==window.before.undo)throw Error('Selection mutated model/Undo');})()`);}
 async function setup(projection='perspective',view='top'){await run(`(async()=>{const a=window.__cadTest;await a.resetProject();await a.execute({kind:'batch',commands:[{op:'create',type:'box',name:'Links',size:[20,20,10],pos:[-20,0,5]},{op:'create',type:'box',name:'Rechts',size:[20,20,10],pos:[20,0,5],solid:false}]});a.select([]);a.view.setView(${jsLiteral(view)});if(a.view.camera().isOrthographicCamera!==(${jsLiteral(projection)}==='ortho'))a.view.toggleProjection();a.view.fit();await a.settled();window.before={model:a.serialize(),undo:a.undoDepth(),generation:a.controller.state().worker.generation};})()`);await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});}
 try{
  await win.loadFile(path.resolve(process.env.FORMNARO_SELECTION_ENTRY||path.join(__dirname,'../work/cad-v011/native-app/index.html')),{query:{test:'1'}});await run(`new Promise((resolve,reject)=>{const start=performance.now(),t=setInterval(()=>{if(window.__cadTest){clearInterval(t);resolve();}else if(window.__cadError||performance.now()-start>60000){clearInterval(t);reject(Error(window.__cadError||'Timeout'));}},20);})`);
  // These gestures use the whole canvas, including the chat's screen area.
  // Minimize it through its normal control before exercising CAD selection.
  await run(`(()=>{document.getElementById('ai-chat-toggle').click();if(!document.getElementById('ai-chat-body').hidden)throw Error('Chat did not minimize');})()`);
  for (const projection of ['perspective', 'ortho']) {
   await setup(projection);
   const hit = await point([-20, 0, 10]);
   await mouse('mouseMoved', hit);
   await mouse('mousePressed', hit);
   await mouse('mouseReleased', hit);
   await run(`(()=>{
    const a=window.__cadTest;
    const fit=document.querySelector('[data-action="fit"]');
    if(a.selection()[0]?.rootId!==a.getModel().nodes[0].id)throw Error('Left part was not selected');
    const coverage=(minX,maxX)=>{
     const rect=a.view.canvas.getBoundingClientRect();
     const points=[minX,maxX].flatMap(x=>[-10,10].flatMap(y=>[0,10].map(z=>a.projectPoint([x,y,z]))));
     return Math.max(...points.flatMap(({x,y})=>[
      Math.abs((x-rect.left)/rect.width-.5)*2,
      Math.abs((y-rect.top)/rect.height-.5)*2,
     ]));
    };
    fit.click();
    const selected=coverage(-30,-10);
    if(selected<.85||selected>.98||coverage(10,30)<=1)throw Error('Selected fit coverage: '+selected);
    a.view.fit();
    a.view.canvas.dispatchEvent(new KeyboardEvent('keydown',{key:'f',bubbles:true}));
    if(Math.abs(coverage(-30,-10)-selected)>.001)throw Error('F did not fit the selection');
    a.select([]);
    fit.click();
    if(coverage(-30,30)>1)throw Error('Whole scene does not fit after clearing selection');
    if(a.serialize()!==window.before.model||a.undoDepth()!==window.before.undo)throw Error('Fit changed the model or undo history');
   })()`);
   checks.push(projection+' selected fit and whole scene fallback');
  }
  for(const projection of ['perspective','ortho']){
   await setup(projection);await drag([-35,-14,10],[11,-9,10]);checks.push(projection+' partial two parts');
   await run('window.__cadTest.select([])');await drag([35,-14,10],[-11,-9,10]);checks.push(projection+' reverse direction');
   await run('window.__cadTest.select([])');await drag([-35,-14,10],[-31,-11,10],false,0);
   await run(`(()=>{const a=window.__cadTest;a.select([{rootId:a.getModel().nodes[1].id,path:[]}]);})()`);await drag([-35,-14,10],[-11,-9,10],true,2);checks.push(projection+' Shift add');
   await run('window.__cadTest.select([])');const start=await point([-35,-14,10]),wide=await point([11,-9,10]),narrow=await point([-31,-11,10]);await mouse('mouseMoved',start);await mouse('mousePressed',start);await mouse('mouseMoved',wide);await run(`if(window.__cadTest.selection().length!==2)throw Error('Wide live count')`);await mouse('mouseMoved',narrow);await mouse('mouseReleased',narrow);await run(`if(window.__cadTest.selection().length)throw Error('Shrinking window retained parts')`);checks.push(projection+' live shrink');
  }
  await setup('ortho');const cancelStart=await point([-35,-14,10]),cancelEnd=await point([11,-9,10]);await mouse('mouseMoved',cancelStart);await mouse('mousePressed',cancelStart);await mouse('mouseMoved',cancelEnd);win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'});await run(`(()=>{const a=window.__cadTest;if(a.selection().length||document.getElementById('selection-marquee').style.display!=='none')throw Error('Esc did not restore selection/hide frame');})()`);await mouse('mouseReleased',cancelEnd);checks.push('Escape restores selection');
  await setup('ortho');await run(`(async()=>{const a=window.__cadTest;await a.mutate(p=>{p.nodes[0].hidden=true;p.nodes[1].locked=true;});window.before={model:a.serialize(),undo:a.undoDepth()};})()`);await drag([-35,-14,10],[11,-9,10],false,1);checks.push('hidden excluded, locked selected');
  await run(`(async()=>{const a=window.__cadTest;await a.resetProject();await a.execute({kind:'batch',commands:[{op:'create',type:'tube',size:[40,40,10],pos:[0,0,5],params:{wall:4}}]});a.select([]);a.view.setView('top');a.view.fit();window.before={model:a.serialize(),undo:a.undoDepth()};})()`);await drag([-3,-3,10],[3,3,10],false,0);checks.push('hole excluded');await drag([-23,-3,10],[-19,3,10],false,1);checks.push('curved silhouette contact');
  await setup('perspective','iso');await run(`(()=>{const a=window.__cadTest;a.select(a.getModel().nodes.map(n=>({rootId:n.id,path:[]})));a.actions.align();})()`);await run('window.__cadTest.settled()');
  const free=await run(`(()=>{const r=window.__cadTest.view.canvas.getBoundingClientRect();return {x:r.left+25,y:r.top+25};})()`);await mouse('mouseMoved',free);await mouse('mousePressed',free);await mouse('mouseReleased',free);
  await run(`(async()=>{const a=window.__cadTest;await a.settled();if(!document.getElementById('align-panel').hidden||document.querySelector('.cad-align-marker')?.checkVisibility()||a.view.groups.alignmentGhosts.children.length)throw Error('Empty click left alignment active');if(a.selection().length!==2)throw Error('Empty alignment click lost selection');if(a.serialize()!==window.before.model||a.undoDepth()!==window.before.undo||a.controller.state().worker.generation!==window.before.generation)throw Error('Empty click changed model/history/worker');if(!a.view.scene.children.some(n=>n.visible&&n.children.some(c=>c.type==='TransformControlsGizmo')))throw Error('Gizmo not restored');})()`);checks.push('empty click exits alignment, selection/worker/model retained');
  await mouse('mousePressed',free);await mouse('mouseReleased',free);await run(`if(window.__cadTest.selection().length)throw Error('Next ordinary empty click did not deselect')`);
  if(errors.length||external.length)throw Error(JSON.stringify({errors,external}));fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({ok:true,checks,errors,external},null,2));console.log(JSON.stringify({ok:true,checks}));app.exit(0);
 }catch(error){fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({ok:false,error:error.message,checks,errors,external},null,2));console.error(error.stack);app.exit(1);}
});

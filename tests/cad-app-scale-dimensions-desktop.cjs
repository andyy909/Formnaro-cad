const { jsLiteral } = require('../backend/js-literal.cjs');
const {app,BrowserWindow,session}=require('electron');
const fs=require('node:fs'),path=require('node:path');
const output=path.resolve(__dirname,'../work/cad-scale-dimensions',process.env.FORMNARO_SCALE_LABEL||'current');fs.mkdirSync(output,{recursive:true});
const profile=fs.mkdtempSync(path.join(output,'profile-'));app.setPath('userData',profile);app.setPath('sessionData',profile);
app.whenReady().then(async()=>{
 const errors=[],external=[];session.defaultSession.webRequest.onBeforeRequest((d,cb)=>{if(/^https?:/i.test(d.url)){external.push(d.url);cb({cancel:true});}else cb({});});
 const win=new BrowserWindow({show:false,width:1500,height:950,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false}}),run=async code=>{
  const reply=await win.webContents.executeJavaScript(`(async()=>{try{return {ok:true,value:await (${code})};}catch(error){return {ok:false,error:error.stack??error.message};}})()`);
  if(!reply.ok)throw Error(reply.error);
  return reply.value;
 };
 win.webContents.on('console-message',d=>{if(d.level==='error')errors.push(d.message);});win.webContents.debugger.attach('1.3');let pressed=false;
 async function mouse(type,p){if(type==='mousePressed')pressed=true;if(type==='mouseReleased')pressed=false;await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type,x:Math.round(p.x),y:Math.round(p.y),button:pressed||type==='mouseReleased'?'left':'none',buttons:pressed?1:0,clickCount:1});}
 async function checkLive(){return run(`(async()=>{const a=window.__cadTest;await a.view.renderReady();const b=window.scaleBefore,o=document.querySelector('.cad-scale-dimensions'),labels=[...o.querySelectorAll('.cad-scale-dimension')];if(!o.checkVisibility()||labels.length!==3||labels.some(e=>!e.checkVisibility()||!e.textContent.includes('mm')))throw Error('Live dimensions missing');if(a.serialize()!==b.model||a.undoDepth()!==b.undo)throw Error('Pointer preview changed CAD/history');const rect=a.view.canvas.getBoundingClientRect(),rs=labels.map(e=>e.getBoundingClientRect());if(rs.some(r=>r.left<rect.left||r.right>rect.right||r.top<rect.top||r.bottom>rect.bottom))throw Error('Dimension label outside viewport');if(rs.some((r,i)=>rs.some((s,j)=>i!==j&&r.left<s.right&&r.right>s.left&&r.top<s.bottom&&r.bottom>s.top)))throw Error('Dimension labels overlap '+JSON.stringify(labels.map((e,i)=>({text:e.textContent,rect:rs[i].toJSON()}))));return labels.map(e=>Number(e.dataset.value));})()`);}
 async function setup(kind,axis=null,sign=1){return run(`(async()=>{const a=window.__cadTest;await a.resetProject();let target;if(${jsLiteral(kind)}==='source'){await a.loadDemo();const root=a.getModel().nodes[0],hole=root.children.find(n=>!n.solid);target={rootId:root.id,path:[hole.id]};}else{const id=${jsLiteral(kind)}==='small-mesh'?await (async()=>{const id=crypto.randomUUID();await a.execute({type:'mesh-create',id,shape:'box',name:'Kleines Netzteil',size:[3.4,3.6,9.3],position:[0,0,4.65],segments:64});return id;})():${jsLiteral(kind)}==='small-cylinder'?(await a.execute({kind:'batch',commands:[{op:'create',type:'cylinder',size:[3.4,3.6,9.3],pos:[0,0,4.65],as:'small'}]})).aliases.small:await a.addShape('box');target={rootId:id,path:[]};if(${jsLiteral(kind)}==='affine')await a.mutate(p=>{const n=p.nodes.find(n=>n.id===id);n.transform[0]=-1.2;n.transform[4]=.35;n.transform[9]=.2;});}a.select([target]);await a.settled();a.view.setView(${jsLiteral(kind)}==='box'?'iso':'top');a.view.fit();await new Promise(r=>setTimeout(r,100));const item=a.getScene().objects.find(n=>n.id===(target.path.at(-1)||target.rootId));window.scaleBefore={model:a.serialize(),undo:a.undoDepth(),revision:a.controller.revision(),target};const axis=${jsLiteral(axis)},sign=${jsLiteral(sign)},handle=axis===2?a.getHeightHandle():axis===null?a.getHandles().find(h=>h.kind==='corner'&&h.corner[0]===1&&h.corner[1]===1):a.getHandles().find(h=>h.kind==='side'&&h.axes[0]===axis&&h.corner[axis]===sign);if(!handle)throw Error('Separate scale grip missing');window.scaleBefore.corner=handle.corner;window.scaleBefore.matrix=item.worldMatrix;window.scaleBefore.bounds=item.localBounds;const p=a.projectPoint(handle.point),q=axis===null?p:a.projectPoint(handle.point.map((v,k)=>v+item.worldMatrix[axis*4+k]*item.localBounds.size[axis]*.3*sign));return {p,delta:axis===null?null:Math.hypot(q.x-p.x,q.y-p.y)>4?{x:q.x-p.x,y:q.y-p.y}:{x:0,y:-36},sizes:item.localBounds.size.map((v,k)=>v*Math.hypot(item.transform[k*4],item.transform[k*4+1],item.transform[k*4+2]))};})()`);}
 try{
  await win.loadFile(path.resolve(process.env.FORMNARO_SCALE_APP_ENTRY||path.join(__dirname,'../work/cad-v011/native-app/index.html')),{query:{test:'1'}});
  await run(`new Promise((resolve,reject)=>{let n=0;const t=setInterval(()=>{if(window.__cadTest){clearInterval(t);resolve();}else if(window.__cadError||n++>3000){clearInterval(t);reject(Error(window.__cadError||'Start timeout'));}},20);})`);
  const cases=[];
  for(const kind of ['box','affine','source']){
   const {p,sizes}=await setup(kind);await mouse('mouseMoved',p);await mouse('mousePressed',p);const initial=await checkLive();if(initial.some((v,k)=>Math.abs(v-sizes[k])>1e-8))throw Error('Initial size mismatch');
   const end={x:p.x+38,y:p.y-29};await mouse('mouseMoved',end);const live=await checkLive();if(live[2]!==initial[2])throw Error('XY corner changed height');if(live.every((v,k)=>v===initial[k]))throw Error('Dimensions not updated while dragging');
   if(!await run("document.querySelector('.cad-scale-preview-status').checkVisibility()"))throw Error('Drag preview status is missing');
   if(kind==='box'){
    await run('(async()=>{await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);})()');await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});await new Promise(r=>setTimeout(r,120));fs.writeFileSync(path.join(output,'live-light.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());
    await run(`(()=>{document.body.dataset.theme='dark';window.__cadTest.view.setTheme(true);})()`);await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});await new Promise(r=>setTimeout(r,120));fs.writeFileSync(path.join(output,'live-dark.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());
   }
   await mouse('mouseReleased',end);
   const committed=await run(`(async()=>{const a=window.__cadTest,b=window.scaleBefore,start=performance.now();while(a.controller.revision()===b.revision){if(performance.now()-start>15000)throw Error('Scale did not commit');await new Promise(r=>setTimeout(r,10));}await a.settled();if(a.undoDepth()!==b.undo+1)throw Error('Scale is not one Undo');if(document.querySelector('.cad-scale-dimensions').checkVisibility())throw Error('Overlay remained after release');const item=a.getScene().objects.find(n=>n.id===(b.target.path.at(-1)||b.target.rootId)),sizes=item.localBounds.size.map((v,k)=>v*Math.hypot(item.transform[k*4],item.transform[k*4+1],item.transform[k*4+2]));await a.actions.undo();if(a.serialize()!==b.model)throw Error('Undo changed originals');return sizes;})()`);
   if(committed.some((v,k)=>Math.abs(v-live[k])>1e-7))throw Error('Live label differs from committed CAD dimension');cases.push({kind,initial,live,committed,oneUndo:true});
  }
  for(const kind of ['box','affine','source'])for(const axis of [0,1,2])for(const sign of axis===2?[1]:[-1,1]){
   const {p,sizes,delta}=await setup(kind,axis,sign);await mouse('mouseMoved',p);await mouse('mousePressed',p);await checkLive();
   const end={x:p.x+delta.x,y:p.y+delta.y};await mouse('mouseMoved',end);const live=await checkLive();
   if(Math.abs(live[axis]-sizes[axis])<.1||live.some((v,k)=>k!==axis&&v!==sizes[k]))throw Error('Axis grip changed wrong dimensions '+JSON.stringify({kind,axis,sign,sizes,live}));
   await mouse('mouseReleased',end);
   await run(`(async()=>{const a=window.__cadTest,b=window.scaleBefore,start=performance.now();while(a.controller.revision()===b.revision){if(performance.now()-start>15000)throw Error('Single-axis scale did not commit');await new Promise(r=>setTimeout(r,10));}await a.settled();const item=a.getScene().objects.find(n=>n.id===(b.target.path.at(-1)||b.target.rootId)),sizes=item.localBounds.size.map((v,k)=>v*Math.hypot(item.transform[k*4],item.transform[k*4+1],item.transform[k*4+2]));if(sizes.some((v,k)=>Math.abs(v-${jsLiteral(live)}[k])>1e-7))throw Error('Single axis live/commit mismatch');const anchor=b.bounds.min.map((v,k)=>k===2||b.corner[k]===1?v:b.bounds.max[k]),point=(m,p)=>[0,1,2].map(k=>m[k]*p[0]+m[4+k]*p[1]+m[8+k]*p[2]+m[12+k]),before=point(b.matrix,anchor),after=point(item.worldMatrix,anchor);if(after.some((v,k)=>Math.abs(v-before[k])>1e-8))throw Error('Opposite edge or bottom moved');if(a.undoDepth()!==b.undo+1)throw Error('Single axis scale not one Undo');await a.actions.undo();if(a.serialize()!==b.model)throw Error('Single axis Undo changed original');})()`);
   cases.push({kind,axis,sign,initial:sizes,live,otherAxesUnchanged:true,anchorFixed:true,undoExact:true});
  }
  for(const cancel of ['escape','pointercancel']){
   const {p}=await setup('affine');await mouse('mouseMoved',p);await mouse('mousePressed',p);await mouse('mouseMoved',{x:p.x+27,y:p.y-31});await checkLive();
   if(cancel==='escape')await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});else await run(`window.__cadTest.view.canvas.dispatchEvent(new PointerEvent('pointercancel',{pointerId:1}))`);
   await mouse('mouseReleased',p);await run(`(async()=>{const a=window.__cadTest,b=window.scaleBefore;await a.settled();if(a.serialize()!==b.model||a.undoDepth()!==b.undo||document.querySelector('.cad-scale-dimensions').checkVisibility())throw Error('Cancel changed original or kept overlay');})()`);
  }
  const selectAxis = '.cad-scale-dimensions input[data-axis="0"]';
  async function click(p) {
   await mouse('mouseMoved',p);
   await mouse('mousePressed',p);
   await mouse('mouseReleased',p);
  }
  async function key(key,code,windowsVirtualKeyCode) {
   for(const type of ['keyDown','keyUp'])
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode});
  }
  async function startInline({p},axis=0) {
   await click(p);
   const label=await run(`(()=>{
    const overlay=document.querySelector('.cad-scale-dimensions'),modal=document.getElementById('modal');
    const labels=[...overlay.querySelectorAll('button.cad-scale-dimension[data-axis]')];
    if(modal.open||document.getElementById('corner-size-0'))throw Error('A grip click opened the old dimension dialog');
    if(!overlay.checkVisibility()||labels.length!==3||labels.some(item=>item.disabled||!item.checkVisibility()))
     throw Error('A grip click did not leave three clickable model dimensions');
    const label=labels.find(item=>item.dataset.axis===${jsLiteral(String(axis))});
    const rect=label.getBoundingClientRect();
    const point={x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)};
    if(!label.contains(document.elementFromPoint(point.x,point.y)))throw Error('Model dimension is covered');
    return point;
   })()`);
   await click(label);
   if(!await run(`document.activeElement.matches(${jsLiteral('.cad-scale-input[data-axis="' + axis + '"]')})`))
    throw Error('The clicked model dimension did not focus its own inline input');
  }
  async function typeInline(value,axis=0) {
   await run(`(()=>{
    const input=document.querySelector(${jsLiteral('.cad-scale-input[data-axis="' + axis + '"]')});
    if(input!==document.activeElement)throw Error('Inline input lost focus before typing');
    input.select();
   })()`);
   await win.webContents.debugger.sendCommand('Input.insertText',{text:String(value)});
  }
  async function freeCanvasPoint() {
   return run(`(()=>{
    const view=window.__cadTest.view,canvas=view.canvas,r=canvas.getBoundingClientRect();
    for(const y of [.22,.38,.64,.79])for(const x of [.12,.24,.71,.86]){
     const point={x:Math.round(r.left+r.width*x),y:Math.round(r.top+r.height*y)};
     if(document.elementFromPoint(point.x,point.y)===canvas&&!view.visualHit({clientX:point.x,clientY:point.y}))
      return point;
    }
    throw Error('No blank model viewport point outside the input and the body');
   })()`);
  }
  async function unchanged() {
   return run(`(()=>{
    const a=window.__cadTest,b=window.scaleBefore;
    return a.serialize()===b.model&&a.undoDepth()===b.undo;
   })()`);
  }
  async function waitForCommit(expected) {
   return run(`(async()=>{
    const a=window.__cadTest,b=window.scaleBefore,start=performance.now();
    while(a.controller.revision()===b.revision){
     if(performance.now()-start>15000)throw Error('Inline dimension did not commit');
     await new Promise(resolve=>setTimeout(resolve,10));
    }
    await a.settled();
    const item=a.getScene().objects.find(o=>o.id===b.target.rootId);
    const dimensions=item.localBounds.size.map((v,k)=>v*Math.hypot(...item.transform.slice(k*4,k*4+3)));
    if(dimensions.some((v,k)=>Math.abs(v-${jsLiteral(expected)}[k])>1e-7)
       ||a.undoDepth()!==b.undo+1)throw Error('Inline dimension changed the wrong axis or Undo depth');
    if(document.querySelector('.cad-scale-dimensions').checkVisibility()
       ||!document.querySelector('.cad-scale-preview-status').hidden)throw Error('Inline editor or preview remained after applying');
    await a.actions.undo();
    if(a.serialize()!==b.model||a.undoDepth()!==b.undo)throw Error('Inline dimension Undo differs');
   })()`);
  }
  const direct=await setup('box',0,1);
  await startInline(direct);
  await typeInline('-1');
  await key('Enter','Enter',13);
  if(!await run(`document.querySelector(${jsLiteral(selectAxis)})?.matches('[aria-invalid="true"]')`)||!await unchanged())
   throw Error('Enter accepted an invalid inline dimension');
  await click(await freeCanvasPoint());
  if(!await run(`document.querySelector(${jsLiteral(selectAxis)})?.checkVisibility()`)||!await unchanged())
   throw Error('A blank canvas click accepted an invalid value or closed its input');
  await key('Escape','Escape',27);
  if(await run("document.querySelector('.cad-scale-dimensions').checkVisibility()")||!await unchanged())
   throw Error('Escape did not close the inline session without committing');
  await startInline(direct);
  const enterValue=direct.sizes[0]+7.25;
  await typeInline(String(enterValue).replace('.',','));
  await key('Enter','Enter',13);
  await waitForCommit([enterValue,...direct.sizes.slice(1)]);

  for(const kind of ['small-cylinder','small-mesh']){
   const grip=await setup(kind,1);
   if(Math.abs(grip.sizes[1]-3.6)>1e-6)throw Error('Depth fixture must start at 3.6 mm');
   await startInline(grip,1);
   await typeInline('4,',1);
   await new Promise(resolve=>setTimeout(resolve,420));
   if(!await unchanged())throw Error('Incomplete decimal was applied');
   if(await run("!document.querySelector('.cad-scale-preview-status').hidden"))throw Error('Typing opened a preview');
   await typeInline('4',1);
   await waitForCommit([grip.sizes[0],4,grip.sizes[2]]);

   await startInline(grip,1);
   await typeInline('5',1);
   await key('Escape','Escape',27);
   await new Promise(resolve=>setTimeout(resolve,420));
   if(!await unchanged()||await run("document.querySelector('.cad-scale-dimensions').checkVisibility()"))
    throw Error('A cancelled automatic dimension edit changed the model');
  }
  const canvasEdit=await setup('box');
  await startInline(canvasEdit);
  await typeInline(String(canvasEdit.sizes[0]+5));
  await click(await freeCanvasPoint());
  await waitForCommit([canvasEdit.sizes[0]+5,...canvasEdit.sizes.slice(1)]);
  if(errors.length||external.length)throw Error(JSON.stringify({errors,external}));const result={ok:true,cases,escape:true,pointercancel:true,clickDimensions:true,directModelDimension:true,inlineCanvasApply:true,inlineEnterApply:true,inlineDepthAutoApply:true,inlineInvalidRetained:true,inlineEscape:true,errors,external};fs.writeFileSync(path.join(output,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));app.exit(0);
 }catch(error){fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({ok:false,error:error.message,errors,external},null,2));console.error(error.stack);app.exit(1);}
});

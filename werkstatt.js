(()=>{
 const toggle=document.querySelector('.toggle'),nav=document.querySelector('#nav');
 function open(v){toggle.setAttribute('aria-expanded',v);nav.classList.toggle('open',v)}
 toggle.addEventListener('click',()=>open(!nav.classList.contains('open')));
 document.addEventListener('click',e=>{if(!toggle.contains(e.target))open(false)});
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&nav.classList.contains('open')){open(false);toggle.focus()}});
 document.addEventListener('focusin',e=>{if(!e.target.closest('.mast'))open(false)});
 document.querySelectorAll('video').forEach(v=>v.addEventListener('play',()=>{document.querySelectorAll('video').forEach(w=>{if(w!==v)w.pause()})}));
 const c=document.querySelector('#copy'),en=document.documentElement.lang==='en';
 c?.addEventListener('click',async()=>{
   const p=document.getElementById('prompt'),s=c.querySelector('span'),txt=s.innerText;
   let ok=false;
   try{await navigator.clipboard.writeText(p.textContent);ok=true}catch{
    const range=document.createRange(),sel=window.getSelection();range.selectNodeContents(p);sel.removeAllRanges();sel.addRange(range);
    try{ok=document.execCommand('copy')}catch{}
    if(ok)sel.removeAllRanges()
   }
   s.innerText=ok?(en?'Copied':'Kopiert'):(en?'Press Ctrl+C':'Strg+C drücken');
   setTimeout(()=>s.innerText=en?'Copy prompt':'Auftrag kopieren',2200);
 });
 const language=document.querySelector('a.lang');
 const languagePage=language.getAttribute('href');
 const sections=[['ki','ai'],['fakten','facts'],['modi','modes'],['aufgaben','tasks'],['ablauf','workflow'],['ki-hinweise','ai-notes'],['modelle','models'],['zugang','access'],['ergebnisse','results'],['rollen','roles'],['versuche','tests'],['inhalt','content'],['webanalyse','web-analytics']];
 function target(){
  const fragment=location.hash.slice(1);
  const pair=sections.find(p=>p[en?1:0]===fragment);
  const other=pair?pair[en?0:1]:fragment;
  language.href=languagePage+(fragment&&document.getElementById(fragment)?'#'+other:'');
  if(!location.hash)return;
  const id=location.hash.slice(1),el=document.getElementById(id);
  if(el){const details=el.closest('details');if(details)details.open=true;
   if(el.matches('button.tab'))requestAnimationFrame(()=>el.click());
   if(id==='benchmark-v13'||details||el.matches('.pg-home .ki'))requestAnimationFrame(()=> (id==='benchmark-v13'?document.getElementById('benchmark'):el).scrollIntoView());
   return
  }
  if(!document.body.classList.contains('pg-home'))return;
  const oldMode=/^(modi(?:-titel)?|modes(?:-title)?|t-(easy|fusion|normal|solid)|p-mode|m-(img|level|link|list|who))$/.test(id);
  const oldTask=/^(aufgaben(?:-titel)?|tasks(?:-title)?)$/.test(id);
  if(oldMode||oldTask){
   const part=id.startsWith('t-')?id:oldMode?(en?'modes':'modi'):(en?'tasks':'aufgaben');
   location.replace((en?'guides':'anleitungen')+'/index.html#'+part);
  }
 }
 window.addEventListener('hashchange',target);window.addEventListener('DOMContentLoaded',target);
})();
(()=>{
 const pics=[...document.querySelectorAll('.story a.zoom')],box=document.querySelector('.story dialog');
 if(!box||!box.showModal)return;
 let index=0;
 function show(i){
  index=(i+pics.length)%pics.length;
  const item=pics[index],img=box.querySelector('img');
  img.src=item.href;img.alt=item.querySelector('img').alt;
  box.querySelector('span').textContent=(index+1)+' / '+pics.length+'   ·   '+item.closest('figure').querySelector('h3 b').textContent;
  if(!box.open)box.showModal()
 }
 pics.forEach((a,i)=>a.addEventListener('click',e=>{if(e.metaKey||e.ctrlKey)return;e.preventDefault();show(i)}));
 box.querySelector('.leave').onclick=()=>box.close();
 box.querySelector('.next').onclick=()=>show(index+1);
 box.querySelector('.prev').onclick=()=>show(index-1);
 box.addEventListener('click',e=>{if(e.target===box||e.target.tagName==='IMG')box.close()});
 box.addEventListener('keydown',e=>{if(e.key==='ArrowRight')show(index+1);if(e.key==='ArrowLeft')show(index-1)});
})();
(()=>{
 const launch=document.querySelector('.k31-start'),modal=document.getElementById('k31-window');
 if(!launch||!modal?.showModal)return;
 const stage=modal.querySelector('.k31-stage'),loading=stage.querySelector('[role=status]');
 const en=document.documentElement.lang==='en';
 const message=document.createElement('span'),bar=document.createElement('progress'),retry=document.createElement('button');
 const title=modal.getAttribute('aria-label');
 const steps=en?['Starting 3D viewer','Loading robot geometry','Building the inspection line','Preparing workpieces','Rendering the first frame']:
  ['3D-Ansicht starten','Roboter aufbauen','Prüflinie aufbauen','Werkstücke vorbereiten','Erstes Bild berechnen'];
 loading.style.cssText='position:absolute;inset:0;z-index:1;text-align:center;padding:25dvh 18px 0;background:#0b1c29';
 bar.style.cssText='display:block;width:min(65vw,320px);margin:14px auto;accent-color:#58d4c2';
 retry.type='button';retry.className='primary';retry.textContent=en?'Try again':'Erneut versuchen';
 retry.style.cssText='margin-top:16px';
 loading.replaceChildren(message,bar,retry);
 let frame,controller,timer;
 const fit=()=>frame?.contentWindow?.postMessage({type:'k31-size',width:stage.clientWidth,height:stage.clientHeight},'*');
 const observer=new ResizeObserver(fit);
 function release(){
  clearTimeout(timer);observer.disconnect();controller?.abort();controller=null;
  frame?.remove();frame=null;
 }
 function failed(webgl=false){
  release();
  loading.hidden=false;
  message.textContent=webgl?
   (en?'The 3D view could not start. Check WebGL 2 or open the demo in a new tab.':'Die 3D-Ansicht startet nicht. Prüfe WebGL 2 oder öffne die Demo in einem neuen Tab.'):
   (en?'Loading stopped. Check your connection or open the demo in a new tab.':'Der Ladevorgang wurde unterbrochen. Prüfe die Verbindung oder öffne die Demo in einem neuen Tab.');
  bar.style.display='none';retry.style.display='inline-flex';
 }
 function watch(){
  clearTimeout(timer);
  timer=setTimeout(()=>failed(),45000);
 }
 window.addEventListener('message',e=>{
  if(!frame||e.source!==frame.contentWindow||!modal.open)return;
  const {type,step}=e.data||{};
  if(type==='k31-failed')return failed(true);
  if(type==='k31-step'&&Number.isInteger(step)&&steps[step]){
   watch();fit();message.textContent=steps[step]+' …';bar.value=75+step*5;
  }
  if(type==='k31-ready'){
   clearTimeout(timer);loading.hidden=true;frame.inert=false;fit();
  }
 });
 async function start(){
  release();
  loading.hidden=false;bar.style.display='block';retry.style.display='none';
  message.textContent=en?'Loading 3D data…':'3D-Daten laden …';
  bar.max=100;bar.removeAttribute('value');
  controller=new AbortController();
  const {signal}=controller;
  watch();
  try{
   let page;
   if(location.protocol!=='file:'){
    const request=new URL(launch.href);
    request.searchParams.set('v',launch.dataset.bytes||'k31-2');
    const response=await fetch(request,{signal,mode:'same-origin'});
    if(!response.ok||!response.headers.get('content-type')?.includes('text/html'))throw Error('K31 response');
    const total=Number(launch.dataset.bytes)||0,reader=response.body.getReader(),chunks=[];
    let loaded=0,last=0;
    for(;;){
     const {value,done}=await reader.read();
     if(done)break;
     chunks.push(value);loaded+=value.length;
     if(performance.now()-last>100){
      watch();last=performance.now();
      if(total)bar.value=Math.min(74,75*loaded/total);
      const mb=(loaded/1e6).toFixed(1);
      message.textContent=(en?'Loading 3D data · ':'3D-Daten laden · ')+(en?mb:mb.replace('.',','))+' MB';
     }
    }
    if(signal.aborted)return;
    if(!loaded)throw Error('K31 empty');
    page=await new Blob(chunks).text();
    if(!page.includes('k31-ready'))throw Error('K31 version');
   }
   if(signal.aborted)return;
   message.textContent=steps[0]+' …';bar.value=75;watch();
   frame=document.createElement('iframe');frame.title=title;
   frame.sandbox='allow-scripts allow-downloads';frame.inert=true;
   frame.addEventListener('load',fit);if(page)frame.srcdoc=page;else frame.src=launch.href;
   stage.append(frame);observer.observe(stage);
  }catch(err){if(!signal.aborted)failed()}
 }
 launch.addEventListener('click',e=>{
  if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||e.button!==0)return;
  e.preventDefault();modal.showModal();start();
 });
 retry.onclick=start;
 modal.querySelector('.k31-head button').onclick=()=>modal.close();
 modal.addEventListener('close',release);
 window.addEventListener('pagehide',()=>{if(modal.open)modal.close();release()});
})();

(()=>{
 const box=document.getElementById('lab-zoom');
 if(!box?.showModal)return;
 const stage=box.querySelector('.lab-pan'),size=box.querySelector('.lab-size');
 const original=size.textContent;
 function zoom(full){
  stage.classList.toggle('actual',full);
  size.textContent=full?size.dataset.fit:original;
  stage.scrollTop=stage.scrollLeft=0;
 }
 function toggle(){zoom(!stage.classList.contains('actual'))}
 document.querySelectorAll('a.lab-picture').forEach(a=>a.addEventListener('click',e=>{
  if(e.ctrlKey||e.shiftKey||e.altKey||e.metaKey||e.button!==0)return;
  e.preventDefault();
  box.querySelector('strong').textContent=a.dataset.view;
  const view=document.createElement('span'),layer=document.createElement('span');
  view.className='lab-frame';layer.className='lab-picture';
  for(const image of a.querySelectorAll('img')){
   const copy=image.cloneNode();copy.loading='eager';layer.append(copy)
  }
  view.append(layer);stage.replaceChildren(view);
  zoom(false);box.showModal();
 }));
 size.addEventListener('click',toggle);
 stage.addEventListener('click',e=>{if(e.target.closest('.lab-picture'))toggle()});
 box.querySelector('.lab-exit').addEventListener('click',()=>box.close());
 box.addEventListener('click',e=>{if(e.target===box)box.close()});
 box.addEventListener('close',()=>stage.replaceChildren());
})();

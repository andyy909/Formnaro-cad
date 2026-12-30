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
 const stage=modal.querySelector('.k31-stage');
 const loading=stage.querySelector('[role=status]');
 const fit=()=>stage.querySelector('iframe')?.contentWindow?.postMessage({
   type:'k31-size',width:stage.clientWidth,height:stage.clientHeight
 },'*');
 const observer=new ResizeObserver(fit);
 const release=()=>{
   observer.disconnect();
   stage.querySelector('iframe')?.remove();
   loading.hidden=false;
 };
 launch.addEventListener('click',e=>{
   if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||e.button!==0)return;
   e.preventDefault();
   release();
   const frame=document.createElement('iframe');
   frame.title=modal.getAttribute('aria-label');
   frame.sandbox='allow-scripts allow-downloads';
   frame.addEventListener('load',()=>{
     if(!frame.isConnected)return;
     fit();
     observer.observe(stage);
     loading.hidden=true;
     frame.style.visibility='visible';
   },{once:true});
   frame.style.visibility='hidden';
   frame.src=launch.href;
   modal.showModal();
   stage.append(frame);
 });
 modal.querySelector('button').onclick=()=>modal.close();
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

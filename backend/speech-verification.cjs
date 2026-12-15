const { jsLiteral } = require('./js-literal.cjs');
const fs=require('node:fs'),path=require('node:path');
exports.verifySpeech=async function(win,{directory}){
 const checks=[],run=code=>win.webContents.executeJavaScript(code),pause=ms=>new Promise(r=>setTimeout(r,ms));
 const check=(ok,label)=>{if(!ok)throw Error(label);checks.push(label);};
 async function until(expr,timeout=120000){const start=Date.now();while(!await run(expr)){if(Date.now()-start>timeout)throw Error('Timeout: '+expr);await pause(100);}}
 const click=selector=>run(`document.querySelector(${jsLiteral(selector)}).click()`);
 const shot=async name=>{await run('window.__cadTest.view.renderReady()');await pause(200);fs.writeFileSync(path.join(directory,name+'.png'),(await win.webContents.capturePage()).toPNG());};
 try{
  await run('window.__cadTest.aiUI.chat.open()');await until("!document.getElementById('ai-chat-mic').disabled");
  await click('#ai-chat-options');await until("document.getElementById('ai-chat-options-dialog').open");await pause(200);
  check(await run("document.getElementById('ai-chat-mic').getBoundingClientRect().width>0"),'Speech controls become visible through the current chat options dialog');
  check(await run("!('getSpeechStatus' in window.offlinecadDesktop)&&!document.getElementById('ai-chat-speech-download')"),'Local speech and model download are absent');
  await run(`window.__speechBefore=window.__cadTest.serialize();window.__speechStreams=[];const get=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);navigator.mediaDevices.getUserMedia=async options=>{const s=await get(options);window.__speechStreams.push(s);return s;};document.getElementById('ai-chat-prompt').value='Vorhandener Auftrag.';`);
  const realFetch=global.fetch;let onlineCalls=0;
  try{
   global.fetch=async(url,options)=>{if(!String(url).startsWith('https://api.deepgram.com/v1/listen?'))return realFetch(url,options);onlineCalls++;check(options.method==='POST'&&options.body.length>44&&options.headers['Content-Type']==='audio/wav','Online recognition sends actual recorded audio through the fixed provider endpoint');return new Response(JSON.stringify({results:{channels:[{alternatives:[{transcript:'Online erkannt: Bohrung 8 mm.'}]}]}}));};
   await run("document.getElementById('ai-chat-speech-setup').open=true;document.getElementById('ai-chat-speech-key').value='synthetic-speech-test-key';document.getElementById('ai-chat-speech-key-save').click();void 0");await until("window.offlinecadDesktop.getOnlineSpeechStatus().then(s=>s.configured)");
  await click('#ai-chat-mic');await until("document.getElementById('ai-chat-mic').getAttribute('aria-pressed')==='true'");
  check(await run("document.getElementById('ai-chat-send').disabled&&document.getElementById('ai-chat-prompt').disabled"),'Recording blocks sending and protects existing draft');
  await shot('recording');await click('#ai-chat-mic-cancel');
  check(await run("!window.__cadTest.aiUI.chat.state().speechBusy&&window.__speechStreams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))&&document.getElementById('ai-chat-prompt').value==='Vorhandener Auftrag.'"),'Discard stops every microphone track and preserves draft');

   const saved=fs.readFileSync(path.join(directory,'portable-data','Sprache-Online.json'),'utf8');check(!saved.includes('synthetic-speech-test-key')&&saved.includes('encryptedKey'),'Online provider key is saved encrypted in the isolated profile');
   await run("document.getElementById('ai-chat-speech-key').scrollIntoView({block:'nearest'});void 0");await pause(100);check(await run("(()=>{const e=document.getElementById('ai-chat-speech-key'),r=e.getBoundingClientRect();return r.width>0&&r.top>=0&&r.bottom<=innerHeight&&e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})()"),'Online key entry is reachable through the chat scroll area');await shot('online-setup');
   await click('#ai-chat-mic');await until("document.getElementById('ai-chat-mic').getAttribute('aria-pressed')==='true'");await pause(1800);await click('#ai-chat-mic');await until("!window.__cadTest.aiUI.chat.state().speechBusy");
   check(onlineCalls===1&&await run("document.getElementById('ai-chat-prompt').value.includes('Online erkannt: Bohrung 8 mm.')"),'Actual recorder and IPC insert the online transcript without submitting the chat');
   check(await run('window.__cadTest.serialize()===window.__speechBefore&&window.__cadTest.aiUI.chat.state().historyCount===0'),'Online dictation leaves the project and chat history unchanged');
   await run(`window.__speechOriginalGet=navigator.mediaDevices.getUserMedia;navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('Denied','NotAllowedError');};void 0;`);
   await click('#ai-chat-mic');await until("!window.__cadTest.aiUI.chat.state().speechBusy");
   check(await run("document.getElementById('ai-chat-speech-status').textContent.includes('Mikrofonzugriff nicht erlaubt')&&!document.getElementById('ai-chat-send').disabled"),'Permission refusal explains recovery and unlocks chat');
   await run('navigator.mediaDevices.getUserMedia=window.__speechOriginalGet;void 0');
   await click('#ai-chat-speech-key-clear');await until("window.offlinecadDesktop.getOnlineSpeechStatus().then(s=>!s.configured)");check(!fs.existsSync(path.join(directory,'portable-data','Sprache-Online.json')),'Removing the speech key removes its isolated settings file');
  }finally{global.fetch=realFetch;}
  win.setSize(1000,680);await pause(300);
  for(const id of ['ai-chat-mic','ai-chat-speech-language','ai-chat-send']){
   if(id==='ai-chat-send')await click('#ai-chat-options-dialog [data-close-options]');
   await run(`document.getElementById(${jsLiteral(id)}).scrollIntoView({block:'nearest'})`);await pause(100);
   check(await run(`(()=>{const e=document.getElementById(${jsLiteral(id)}),r=e.getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})()`),'Minimum window: '+id+' is reachable through the chat scroll area');
  }
  await shot('compact');
  return {ok:true,checks,fixture:'Synthetic German Windows Hedda speech; Chromium fake audio device. No physical microphone or cloud recognizer.',cloudRequests:0};
 }catch(error){await shot('failed').catch(()=>{});fs.writeFileSync(path.join(directory,'failure.json'),JSON.stringify({error:error.message,checks},null,2));throw error;}
};

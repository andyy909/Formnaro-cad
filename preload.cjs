const {contextBridge,ipcRenderer}=require('electron');
function practiceWindowOnly(name){if(process.argv.includes('--formnaro-practice')&&(/^(?:cad-(?:data|layout|log|project):folder|cad-file:save|cad-project:(?:open|save)$|cad-speech:windows-dictation|cad-ai:(?:provider-docs|subscription-open|context-folder|chatgpt-(?:start|usage|welcome)|mistral-(?:start|open|copy)|generate|test|agent-send)$)/.test(name)))throw Error('Diese Aktion öffnet externe Dateien, Programme oder einen Anbieterzugang und ist außerhalb des Übungsfensters.');}
async function invokeReply(name,value){try{practiceWindowOnly(name);return await ipcRenderer.invoke(name,value);}catch(error){return {ok:false,error:String(error.message)};}}
async function invoke(name,value){try{practiceWindowOnly(name);const response=await ipcRenderer.invoke(name,value);if(!response.ok){const error=Error(response.error);if(response.code)error.code=response.code;if(response.feedback)error.feedback=response.feedback;if(response.aiUsage)error.aiUsage=response.aiUsage;if(response.aiRetryable)error.aiRetryable=true;throw error;}return response.value;}catch(error){if(process.argv.includes('--formnaro-error-log')&&!name.startsWith('cad-log:')&&error.name!=='AbortError')ipcRenderer.invoke('cad-log:write',{source:'desktop-ipc',operation:name,name:error.name,code:error.code,message:error.message,stack:error.stack}).catch(()=>{});throw error;}}
function invokeSync(name,value){practiceWindowOnly(name);const response=ipcRenderer.sendSync(name,value);if(!response?.ok)throw Error(response?.error||'Portable Daten konnten nicht geladen werden.');return response.value;}
function automationFailure(id,error){const errorCode=typeof error.code==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(error.code)?error.code:undefined;ipcRenderer.send('cad-ai:reply',{id,error:String(error.message),...(error.feedback?{feedback:error.feedback}:{}),...(errorCode?{errorCode}:{})});}
const compact=process.argv.includes('--formnaro-compact');
const ensurePackage=(id,english=document.documentElement.lang==='en')=>invoke('cad-compact:ensure',{id,english});
async function withPackage(id,fn){
 if(compact&&!await ensurePackage(id))throw Error('Installation abgebrochen / Installation cancelled');
 return fn();
}
contextBridge.exposeInMainWorld('offlinecadDesktop',{
 ...(compact?{ensurePackage}:{}),
 ...(!process.argv.includes('--formnaro-practice')?{purchaseRequest:value=>invoke('cad-purchase:request',value),orcaRequest:value=>invoke('cad-orca:request',value)}:{}),
 ...(process.argv.includes('--formnaro-local-ai')?{localAI:value=>invoke('cad-ai:local',value),training:request=>invoke('cad-ai:local',{action:'training',request})}:{}),
 ...(process.argv.includes('--formnaro-training')?{training:value=>invoke('cad-ai:training',value)}:{}),
 developmentEvidence:value=>invoke('cad-ai:development-evidence',value),
 diagnostics:value=>invoke('cad-ai:diagnostics',value),onDiagnosticEvent:callback=>{const fn=(_event,value)=>callback(value);ipcRenderer.on('cad-ai:diagnostic-event',fn);return ()=>ipcRenderer.removeListener('cad-ai:diagnostic-event',fn);},
 ...(!process.argv.includes('--formnaro-practice')?{openAboutLink:key=>invoke('cad-about:open',key)}:{}),
 ...(!process.argv.includes('--formnaro-practice')?{openCutout:()=>invoke('cad-photo:open-cutout')}:{}),
 cadMemoryStatus:()=>invoke('cad-ai:memory'),
 automationState:value=>ipcRenderer.send('cad-ai:model-state',value),
 automationProgress:value=>ipcRenderer.send('cad-ai:progress',value),
 automationCommitted:value=>ipcRenderer.send('cad-ai:committed',value),
 ...(process.argv.includes('--formnaro-practice')?{
  onPracticePlan:callback=>{const fn=(_event,value,projectCopy,files,phase)=>callback(value,projectCopy,files,phase);ipcRenderer.on('cad-practice:plan',fn);return ()=>ipcRenderer.removeListener('cad-practice:plan',fn);},
  onPracticeBlur:callback=>{const fn=(_event,value)=>callback(value);ipcRenderer.on('cad-practice:blur',fn);return ()=>ipcRenderer.removeListener('cad-practice:blur',fn);},
  onPracticeCancel:callback=>{const fn=()=>callback();ipcRenderer.on('cad-practice:cancel',fn);return ()=>ipcRenderer.removeListener('cad-practice:cancel',fn);},
  practiceObservation:value=>invoke('cad-practice:observation',value),practiceClose:()=>invoke('cad-practice:close'),practiceParent:()=>invoke('cad-practice:parent'),practiceReady:()=>invoke('cad-practice:ready'),practiceAbort:()=>invoke('cad-practice:abort'),practiceStatus:value=>invoke('cad-practice:status',value),practiceTempo:value=>invoke('cad-practice:tempo',value),submitPracticeResult:value=>invoke('cad-practice:result',value),practiceInput:value=>invoke('cad-practice:input',value)
 }:{startPractice:value=>invoke('cad-practice:start',value),continuePractice:value=>invoke('cad-practice:continue',value),practiceProjectResult:value=>invoke('cad-practice:project-result',value),cancelPractice:()=>invoke('cad-practice:cancel')}),
 aiToolLibrary:value=>invoke('cad-ai-tools:request',value),aiToolLibraryReply:value=>invokeReply('cad-ai-tools:request',value),
 aiTasksReply:value=>ipcRenderer.invoke('cad-ai-tasks:request',value),
 readAIContextNote:value=>invoke('cad-ai:note-read',value),appendAIContextNote:value=>invoke('cad-ai:note-append',value),
 ...(process.argv.includes('--formnaro-error-log')?{recordError:value=>invoke('cad-log:write',value),openErrorLogFolder:()=>invoke('cad-log:folder'),getErrorLogStatus:()=>invoke('cad-log:status')}:{}),
 ...(process.argv.includes('--formnaro-portable-data')?{initializeProgramData:value=>invokeSync('cad-data:initialize',value),initializeProgramDataAsync:value=>invoke('cad-data:initialize-async',value),changeProgramData:value=>({...invokeSync('cad-data:change',value),value:value.value}),changeRecoveryData:value=>invoke('cad-data:change-recovery',value),openProgramDataFolder:()=>invoke('cad-data:folder')}:{}),
 getOnlineSpeechStatus:()=>invoke('cad-speech:online-status'),saveOnlineSpeechKey:value=>invoke('cad-speech:online-save',value),transcribeSpeech:value=>invoke('cad-speech:transcribe',value),cancelSpeech:value=>invoke('cad-speech:cancel',value),
 ...(process.platform==='win32'?{openWindowsDictation:()=>invoke('cad-speech:windows-dictation')}:{}),
 getFreeCADStatus:()=>invoke('cad-freecad:status'),runFreeCADReply:value=>withPackage('freecad',()=>ipcRenderer.invoke('cad-freecad:run',value)).catch(e=>({ok:false,error:e.message})),cancelFreeCAD:value=>invoke('cad-freecad:cancel',value),
 saveFile:value=>invoke('cad-file:save',value),
 cancelFileSave:value=>invoke('cad-file:cancel',value),
 readGeometryBlock:value=>invoke('cad-project:readBlock',value),openPackRecovery:()=>invoke('cad-project:openPackRecovery'),savePackRecovery:value=>invoke('cad-project:savePackRecovery',value),
 printDrawingPdf:value=>invoke('cad-drawing:pdf',value),
 ...(process.argv.includes('--formnaro-stl-converter')?{convertStl:value=>withPackage('converter',()=>invoke('cad-stl:convert',value)),analyseStl:value=>withPackage('converter',()=>invoke('cad-stl:analyse',value)),cancelStl:value=>invoke('cad-stl:cancel',value),onStlProgress:callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on('cad-stl:progress',listener);return ()=>ipcRenderer.removeListener('cad-stl:progress',listener);}}:{}),
 listProjects:()=>invoke('cad-project:list'),openProject:value=>invoke('cad-project:open',value),saveProject:value=>invoke('cad-project:save',value),saveProjectReply:value=>invokeReply('cad-project:save',value),openProjectsFolder:()=>invoke('cad-project:folder'),projectThumbnail:value=>invoke('cad-project:thumbnail',value),cacheProjectThumbnail:value=>invoke('cad-project:cacheThumbnail',value),
 ...(!process.argv.includes('--formnaro-practice')?{tabletAddresses:()=>invoke('cad-tablet:addresses'),
  tabletFaceSketchRecipients:()=>invoke('cad-tablet:faceSketchRecipients'),
  queueTabletFaceSketch:value=>invoke('cad-tablet:queueFaceSketch',value),
  queueTabletFaceSketches:value=>invoke('cad-tablet:queueFaceSketches',value),
  tabletKnown:()=>invoke('cad-tablet:known'),revokeTablet:value=>invoke('cad-tablet:revoke',value),
  beginTabletTransfer:value=>invoke('cad-tablet:begin',value),copyTabletTransferCode:()=>invoke('cad-tablet:copy'),
  stopTabletTransfer:()=>invoke('cad-tablet:stop'),openTabletInbox:()=>invoke('cad-tablet:inbox')}:{}),
 getLayouts:()=>invoke('cad-layout:get'),changeLayouts:value=>invoke('cad-layout:change',value),openLayoutsFolder:()=>invoke('cad-layout:folder'),
 getAISubscriptionUsage:value=>invoke('cad-ai:subscription-usage',value),openAISubscriptionUsage:()=>invoke('cad-ai:subscription-open'),
 startChatGPTLogin:value=>invoke('cad-ai:chatgpt-start',value),getChatGPTStatus:()=>invoke('cad-ai:chatgpt-status'),cancelChatGPTLogin:()=>invoke('cad-ai:chatgpt-cancel'),logoutChatGPT:()=>invoke('cad-ai:chatgpt-logout'),acknowledgeChatGPT:()=>invoke('cad-ai:chatgpt-welcome'),openChatGPTUsage:()=>invoke('cad-ai:chatgpt-usage'),
 ...(process.argv.includes('--formnaro-portable-ai')?{portableAISetup:value=>invoke('cad-ai:portable-setup',value)}:{}),
 getAISettings:()=>invoke('cad-ai:get'),getAIUsageStatistics:value=>invoke('cad-ai:usage',value),getAIExchangeRate:()=>invoke('cad-ai:exchange'),refreshAIExchangeRate:()=>invoke('cad-ai:exchange-refresh'),captureAssistantFrame:()=>invoke('cad-ai:guide-frame'),getAIContextMetrics:value=>invoke('cad-ai:context-metrics',value),recordAIExperience:value=>invoke('cad-ai:experience',value),openAIContextFolder:()=>invoke('cad-ai:context-folder'),saveAISettings:value=>invoke('cad-ai:save',value),generateAI:value=>invoke('cad-ai:generate',value),generateAIReply:value=>invokeReply('cad-ai:generate',value),testAI:()=>invoke('cad-ai:test'),cancelAI:value=>invoke('cad-ai:cancel',value),
 getAIModels:value=>invoke('cad-ai:models',value),selectAIProvider:value=>invoke('cad-ai:provider',value),selectAIModel:value=>invoke('cad-ai:model',value),selectAIEffort:value=>invoke('cad-ai:effort',value),
 openAIProviderDocs:()=>invoke('cad-ai:provider-docs'),
 openMistralLogin:()=>invoke('cad-ai:mistral-open'),copyMistralLogin:()=>invoke('cad-ai:mistral-copy'),getMistralStatus:()=>invoke('cad-ai:mistral-status'),startMistralLogin:()=>invoke('cad-ai:mistral-start'),cancelMistralLogin:()=>invoke('cad-ai:mistral-cancel'),logoutMistral:()=>invoke('cad-ai:mistral-logout'),
 sendAgent:value=>invoke('cad-ai:agent-send',value),resetAgent:()=>invoke('cad-ai:agent-reset'),
 onAgentEvent:callback=>{const listener=(_event,value)=>callback(value);ipcRenderer.on('cad-ai:agent-event',listener);return ()=>ipcRenderer.removeListener('cad-ai:agent-event',listener);},
 onAutomationCancel:callback=>{const listener=(_event,value)=>{if(Number.isSafeInteger(value?.id))callback(value.id);};ipcRenderer.on('cad-ai:cancel-request',listener);return ()=>ipcRenderer.removeListener('cad-ai:cancel-request',listener);},
 onAutomation:callback=>{const listener=async(_event,request)=>{try{const reply=await callback(request.method,request.args,request.id);if(reply?.format==='FormnaroAutomationReply'&&reply.version===1){if(reply.ok===true)ipcRenderer.send('cad-ai:reply',{id:request.id,value:reply.value});else if(reply.ok===false&&typeof reply.error?.message==='string')automationFailure(request.id,reply.error);else throw Error('Ungültige native CAD-Antwort.');}else ipcRenderer.send('cad-ai:reply',{id:request.id,value:reply});}catch(e){automationFailure(request.id,e);}};ipcRenderer.on('cad-ai:request',listener);return ()=>ipcRenderer.removeListener('cad-ai:request',listener);}
});


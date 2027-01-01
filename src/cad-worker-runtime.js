import {cadNativeMemory,CAD_MEMORY_POLICY} from './cad-native-memory.js';
import {verifyStepDrillExports} from './cad-step-drill-verify.js';
import {nativePartProperties} from './cad-part-properties-native.js';
import {rerunBoundFreeCADNative} from './cad-freecad-rerun-bound-native.js';
import {replaceFreeCADDocumentNative} from './cad-freecad-replacement-native.js';
import {measureCadBore} from './cad-bore-check-native.js';
import {validateAIResultChecks,resolveAIResultTarget} from './cad-ai-result-checks.js';
import {cadMeshCopyNative} from './cad-mesh-copy-native.js';
import {offsetSketchContour} from './sketch-offset-native.js';
import {faceSketchNative} from './cad-face-sketch-native.js';
import {aiFeedback} from './ai-feedback.js';
import {checkCadAIResultNative} from './cad-ai-result-checks-native.js';
import {createCadService} from './cad-service.js';
import {cadProjectSnapshot,cadProjectRevision,cadProjectReadView} from './cad-project.js';
import {createCadFinishNative} from './cad-finish-native.js';
import {createCadToolsNative} from './cad-tools-native.js';
import {createCadTransactions} from './cad-transactions.js';
import {createCadCommandRouter} from './cad-command-router.js';
import {nativeRecipeForInput,nativeRecipeEdit} from './cad-form-runtime.js';
import {createCadPrecisionNative} from './cad-precision-native.js';
import {createCadDrawingNative} from './cad-drawing-native.js';
import {updateCadProjectParameters} from './cad-project-parameters-native.js';
import {updateCadParameterPatterns} from './cad-linked-pattern-update-native.js';
import {planCadParameterPatterns} from './cad-linked-pattern-update-data.js';
import {createCadLinkedContoursNative,updateCadAssociative} from './cad-linked-contours-native.js';
import {cadSketchFaceHit} from './cad-sketch-attachment-native.js';
import {createCadClickMeasureNative} from './cad-click-measure-native.js';
import {createCadAIReferencesNative} from './cad-ai-feature-references-native.js';
import {editCadAIFeaturesNative} from './cad-ai-feature-edits-native.js';
import {validateCadFontLibrary} from './cad-fonts.js';
import {cadFontInfo} from './cad-font-outline.js';
import {assertCadKernelUsable,isCadKernelFatal,isCadKernelPoisoned,poisonCadKernel} from './cad-kernel-fatal.js';
import {cadBooleanMemoryMessage,cadMemoryExhaustion} from './cad-memory-guard.js';
import {setCadExactUnions} from './cad-native-kernel.js';
import {stepMeshTask} from './cad-step-mesh.js';

// Transport-independent entry point; the browser and native test thread use
// the same service. Responses carry both worker generation and model revision.
export function createCadWorkerRuntime({createKernel,postMessage,createStepWorker,makeRecipe=nativeRecipeForInput,editRecipe=nativeRecipeEdit,memoryPolicy=CAD_MEMORY_POLICY}={}){
  const hostRequests=new Map();let hostSequence=0;
  let generation=null,ready=null,service=null,kernel=null,router=null,precision=null,tail=Promise.resolve(),closed=false,fonts=[];
  function reply(request,payload){if(!closed&&generation===request.generation)postMessage({id:request.id,generation,revision:request.revision,heapBytes:kernel?.wasmMemory?.buffer?.byteLength??0,...(['result','error'].includes(payload.type)&&kernel?{memory:{...cadNativeMemory(kernel).state(),constructions:service?.constructionState().total??0}}:{}),...payload});}
  function hostRequest(message,request){if(closed||message.generation!==generation)return Promise.reject(Object.assign(Error('Native Worker-Rückfrage abgebrochen.'),{name:'AbortError',code:'ABORTED'}));return new Promise((resolve,reject)=>{const callId=++hostSequence;hostRequests.set(callId,{message,resolve,reject});try{reply(message,{type:'hostRequest',callId,request});}catch(error){hostRequests.delete(callId);reject(error);}});}
  async function compute(message){
    const importJob=message.request?.job==='command'&&message.request?.operation?.kind==='importStlHousing';
    // Successful worker retirement is requested by the controller after an
    // empty model is committed, never while an empty preview is unconfirmed.
    const recycle=(failed=false)=>failed&&importJob&&(kernel?.wasmMemory?.buffer?.byteLength??0)>=512*1024*1024;
    try{
      await ready;
      if(closed||generation!==message.generation)return;
      assertCadKernelUsable(kernel);
      setCadExactUnions(kernel,message.exactUnions??[]);cadNativeMemory(kernel).check('request-'+message.request?.job);if((kernel?.wasmMemory?.buffer?.byteLength??0)>=memoryPolicy.stopBytes)throw Object.assign(Error('CAD-Speicherbudget erreicht.'),{code:'CAD_MEMORY_BUDGET'});
      const started=message.measureTiming===true?performance.now():null;
      const request=message.request,readOnly=['display','query','exportMeshes','exportStep','exportModel'].includes(request.job);
      // The scene and display readers can share this fully validated immutable
      // snapshot and its revision. Never trust a caller-owned frozen object.
      const viewRead=request.job==='display'||(request.job==='query'&&request.query?.kind==='scene');
      const project=viewRead?cadProjectReadView(request.project):cadProjectSnapshot(request.project);
      // Read-only requests without a separate baseline have exactly one input.
      // Validate and hash it once; editing jobs still own independent copies.
      const baseline=readOnly&&request.baseline==null?project:cadProjectSnapshot(request.baseline??request.project),baselineRevision=cadProjectRevision(baseline);
      if(baselineRevision!==message.revision){const error=Error('CAD-Worker erhielt ein anderes Ausgangsmodell.');error.code='STALE_REVISION';throw error;}
      if(readOnly&&(baseline===project?baselineRevision:cadProjectRevision(project))!==message.revision){const error=Error('CAD-Abfragen und Export benötigen den bestätigten Modellstand.');error.code='UNCONFIRMED_PROJECT';throw error;}
      const progress=value=>reply(message,{type:'progress',value});progress({phase:request.job==='query'?'query-'+request.query?.kind:request.job});let result;
      if(['exportModel','exportMeshes','exportStep'].includes(request.job))await verifyStepDrillExports(service,project,{ids:request.options?.ids});
      if(request.job==='query'&&['svgProjection','drawingProjection'].includes(request.query?.kind))await verifyStepDrillExports(service,project,{ids:request.query.options?.ids});
      const operationStarted=started===null?null:performance.now();
      const displayTiming=started!==null&&request.job==='display'?{cacheLookupMs:0,colorPartitionMs:0,brepReadMs:0,tessellationMs:0}:undefined;
      switch(request.job){
        case 'patternConsumerChoices':{
          const operation=request.operation,options={oc:kernel,service,collectConsumerChoices:true,freecadRun:value=>hostRequest(message,value),editRecipe:(node,patch)=>editRecipe(kernel,node,patch,{fonts})};
          if(operation?.kind==='projectParameters'){
            if(Object.keys(operation).some(key=>!['kind','data','variantId','consumerBindings'].includes(key))||!project.linkedPatterns?.patterns.length||!planCadParameterPatterns(project,operation.data,{variantId:operation.variantId}).requiresPatternUpdate)throw Error('Eine betroffene Muster-/Parameteränderung für die Bezugswahl wählen.');
            result=await updateCadParameterPatterns(project,operation,options);
          }else if(operation?.kind==='linkedPattern'||operation?.kind==='tool'&&operation.name==='previewRebindDrills')result=await router.run(project,operation,{baseline,progress,...options});
          else throw Error('Unbekannter Auftrag zur gemeinsamen Bezugswahl.');
          if(!result.consumerChoices)throw Error('Der native Auftrag hat keine gesonderte Bezugswahl geliefert.');
          break;
        }
        case 'command':
          if(request.operation?.kind==='freecadBoundRerun')result=await rerunBoundFreeCADNative(project,request.operation,{oc:kernel,service,freecadRun:value=>hostRequest(message,value),editRecipe:(node,patch)=>editRecipe(kernel,node,patch,{fonts})});
          else if(request.operation?.kind==='freecadReplacement')result=await replaceFreeCADDocumentNative(project,request.operation,{oc:kernel,service,freecadRun:value=>hostRequest(message,value),editRecipe:(node,patch)=>editRecipe(kernel,node,patch,{fonts})});
          else if(request.operation?.kind==='featureEdits')result=await editCadAIFeaturesNative(project,request.operation,{oc:kernel,service,router,freecadRun:value=>hostRequest(message,value),editRecipe:(node,patch)=>editRecipe(kernel,node,patch,{fonts})});
          else if(request.operation?.kind==='associativeUpdate')result=await updateCadAssociative(project,request.operation,{oc:kernel,service,freecadRun:value=>hostRequest(message,value),editRecipe:(node,patch)=>editRecipe(kernel,node,patch,{fonts})});
          else if(request.operation?.kind==='projectParameters'){
            if(Object.keys(request.operation).some(key=>!['kind','data','variantId','consumerBindings'].includes(key)))throw Error('Unbekannte Felder der Projektmaß-Aktualisierung.');
            if(project.linkedPatterns?.patterns.length&&planCadParameterPatterns(project,request.operation.data,{variantId:request.operation.variantId}).requiresPatternUpdate)result=await updateCadParameterPatterns(project,request.operation,{oc:kernel,service,freecadRun:value=>hostRequest(message,value),editRecipe:(node,patch)=>editRecipe(kernel,node,patch,{fonts})});
            else if(request.operation.consumerBindings!==undefined)throw Error('Gemeinsame Kopienbezüge benötigen eine betroffene Musteränderung.');
            else if(project.contourLinks?.links.length||request.operation.data?.version===2)result=await updateCadAssociative(project,{...request.operation,kind:'associativeUpdate'},{oc:kernel,service,freecadRun:value=>hostRequest(message,value),editRecipe:(node,patch)=>editRecipe(kernel,node,patch,{fonts})});
            else result={...await updateCadProjectParameters(project,request.operation.data,{service,editRecipe:(node,patch)=>editRecipe(kernel,node,patch,{fonts}),variantId:request.operation.variantId}),changes:[{op:'projectParameters',label:'Projektmaße aktualisieren'}],aliases:{},warnings:[]};
          }else if(request.operation?.kind==='importStepAssembly' && request.stepQuality){
            const stepMesh=request.parallelStepMesh ? stepMeshTask(request.stepQuality,createStepWorker) : undefined;
            try{
              result=await router.run(project,request.operation,{baseline,progress,stepMesh});
              await stepMesh?.finish();
            }finally{stepMesh?.dispose();}
            // One appended STEP body can return its native scene and display
            // with the command. Do not send the full project back twice.
            const added=result.project.nodes.at(-1);
            if(result.project.nodes.length===project.nodes.length+1 && added?.source==='step' &&
               !added.hidden && !added.suppressed && !project.nodes.some(node=>node.id===added.id)){
              const view=cadProjectReadView(result.project),ids=[added.id],quality=request.stepQuality;
              const scene=router.scene(view,[],ids);
              const meshes=service.display(view,quality,{colored:true,ids});
              result.stepView={id:added.id,quality,scene,meshes};
            }
          }else result=await router.run(project,request.operation,{baseline,progress,freecadRun:value=>hostRequest(message,value)});
          if(request.display)result.display=service.display(result.project,request.quality);break;
        case 'rebuild':result={project:await service.rebuild(project,{progress,baseline,restoreUnresolvedSources:request.restoreUnresolvedSources===true})};if(request.display)result.display=service.display(result.project,request.quality);break;
        case 'create':{
          project.nodes.push(service.nativeNode(request.recipe,request.options));result={project:await service.rebuild(project,{progress,baseline})};if(request.display)result.display=service.display(result.project,request.quality);break;
        }
        case 'display':result=service.display(project,request.quality,{colored:!!request.colored,knownMeshes:request.knownMeshes,timings:displayTiming,primeScene:request.primeScene===true,...(request.ids!==undefined?{ids:request.ids}:{})});break;
        case 'exportMeshes':result=service.exportMeshes(project,request.quality);break;
        case 'exportStep':result=service.exportStep(project);break;
        case 'exportModel':result=await service.exportModel(project,request.options);if(result&&Array.isArray(result.mapping?.skippedConnections))result={...result,skippedConnections:result.mapping.skippedConnections};break;
        case 'query':{
          if(request.query?.kind==='stepDrillIntegrity'){result=await verifyStepDrillExports(service,project,request.query.options);break;}
          if(request.query?.kind==='partProperties'){const options=request.query.options;if(!options||Object.keys(options).some(k=>k!=='id'))throw Error('Ein Teil für die Masseprüfung wählen.');const node=service.productionNodes(project,{ids:[options.id]})[0];if(!node)throw Error('Ein sichtbares CAD-Materialteil wählen.');result=nativePartProperties(kernel,node);break;}
          if(request.query?.kind==='featureReference'){result=createCadAIReferencesNative({oc:kernel,service})(project,request.query.options);break;}
          if(request.query?.kind==='drawingProjection'){result=createCadDrawingNative({oc:kernel,service})(project,request.query.options);break;}
          if(request.query?.kind==='linkedFaceCandidate'){result=createCadLinkedContoursNative({oc:kernel,service}).candidate(project,request.query.options);break;}
          if(['faceSketch','tabletFaceSketch'].includes(request.query?.kind)){
            const options=request.query.options??{},tablet=request.query.kind==='tabletFaceSketch';
            const keys=tablet?['nodeId','faceIndex','viewAxes']:['nodeId','faceIndex'];
            if(Object.keys(options).some(k=>!keys.includes(k))||(tablet&&!options.viewAxes))
              throw Error('CAD-Flächenkontur benötigt Teil und Fläche.');
            const node=project.nodes.find(n=>n.id===options.nodeId);if(!node||node.kind!=='cad'||!node.solid)throw Error('Sichtbares natives CAD-Materialteil auswählen.');
            const visible=service.productionNodes(project,{ids:[node.id]});if(!visible.length)throw Error('Sichtbares natives CAD-Materialteil auswählen.');
            const shape=service.worldShape(node);try{result=faceSketchNative(kernel,shape,options.faceIndex,
              tablet?{viewAxes:options.viewAxes}:undefined);}finally{shape.delete();}break;
          }
          if(request.query?.kind==='sketchOffset'){result=offsetSketchContour(kernel,request.query.options);break;}
          if(request.query?.kind==='jointCollisionSurface'){const options=request.query.options;if(!options||Object.keys(options).some(k=>k!=='id')||typeof options.id!=='string')throw Error('Ein CAD-Teil für die diskrete Kollisionsprüfung wählen.');const copied=cadMeshCopyNative(kernel,project,{target:{rootId:options.id,path:[]},quality:{deflection:.01,angleDegrees:5},readOnly:true});if(copied.node.mesh.triangles.length/3>200000)throw Error('Diskrete Kollisionsprüfung: höchstens 200.000 Dreiecke je CAD-Oberfläche.');result={node:copied.node,quality:copied.report.quality};break;}
          if(request.query?.kind==='thicknessSurface'){
            const node=project.nodes.find(n=>n.id===request.query.options?.id);if(node?.kind!=='cad'||!node.solid)throw Error('Vollständiger CAD-Materialkörper erforderlich.');
            result=service.display({...project,nodes:[node],workplane:{...project.workplane,reference:null}},request.query.options.quality,{colored:false})[0];
            if(result.mesh.triangles.length/3>200000)throw Error('Mehr als 200.000 Anzeigedreiecke. Anzeigequalität reduzieren.');break;
          }
          if(request.query?.kind==='tabletSketchPlane'){
            const {id,point,normal}=request.query.options;
            const support=project.nodes.find(node=>node.id===id&&node.kind==='cad'&&node.solid&&!node.suppressed);
            if(!support)throw Error('Der CAD-Bezugskörper ist nicht mehr verfügbar.');
            result=cadSketchFaceHit(kernel,service,support,point,normal);
            break;
          }
          if(['clickSurface','clickSurfaceDistance'].includes(request.query?.kind)){const measurement=createCadClickMeasureNative({oc:kernel,service});result=measurement[request.query.kind==='clickSurface'?'pick':'distance']({...request.query.options,project});break;}
          if(request.query?.kind==='fontInfo'){result=await cadFontInfo(request.query.options?.base64);break;}
          if(request.query?.kind==='fontLibrary'){fonts=validateCadFontLibrary(request.query.options?.fonts);result={count:fonts.length};break;}
          if(request.query?.kind==='scene'){result=router.scene(project,request.query.options?.selection,request.sceneRootIds);break;}
          if(request.query?.kind==='bore'){const check=validateAIResultChecks([{...request.query.options,kind:'bore'}])[0],scene=router.scene(project);result=measureCadBore({oc:kernel,project,object:resolveAIResultTarget(scene,check.target),check});break;}
          if(request.query?.kind==='aiResultChecks'){result=checkCadAIResultNative({oc:kernel,project,scene:router.scene(project),checks:request.query.options?.checks,aliases:request.query.options?.aliases});break;}
          if(request.query?.kind==='bounds'&&request.query.options?.targets){result=router.bounds(project,request.query.options);break;}
          const nativeQueries=['edges','edgesInRectangle','section','svgProjection','wallThickness','collision'];
          if(nativeQueries.includes(request.query?.kind)){
            const options=request.query.options??{},node=id=>{const value=project.nodes.find(n=>n.id===id);if(!value||value.kind!=='cad')throw Error('CAD-Präzisionsziel fehlt oder ist eine Netzreferenz.');return value;};
            if(request.query.kind==='collision')result=precision.collision({...options,left:node(options.leftId),right:node(options.rightId)});
            else if(request.query.kind==='svgProjection')result=precision.svgProjection({...options,nodes:service.productionNodes(project,{ids:options.ids})});
            else result=precision[request.query.kind]({...options,node:node(options.nodeId),revision:message.revision});break;
          }
          const store=createCadTransactions({initial:project,build:p=>service.rebuild(p)}),tools=createCadToolsNative({oc:kernel,service,transactions:store});
          if(!['bounds','rayPick','minimumDistance','referencePoints'].includes(request.query?.kind))throw Error('Unbekannte native CAD-Abfrage.');result=tools[request.query.kind](request.query.options);break;
        }
        case 'importStep':project.nodes.push(service.stepNode(request.bytes,request.options));result={project:await service.rebuild(project,{progress,baseline})};if(request.display)result.display=service.display(result.project,request.quality);break;
        default:throw Error('Unbekannter CAD-Workerauftrag.');
      }
      const timing=started===null?undefined:{preparationMs:operationStarted-started,operationMs:performance.now()-operationStarted,...(displayTiming?{display:displayTiming}:{})};
      cadNativeMemory(kernel).sample('request-complete');const retire=recycle()||(kernel?.wasmMemory?.buffer?.byteLength??0)>=memoryPolicy.retireBytes;reply(message,{type:'result',result,...(timing?{timing}:{}),recycleWorker:retire,...(retire?{proofs:service.exportProofs()}:{})});
    } catch (error) {
      const fatal = isCadKernelFatal(error) || isCadKernelPoisoned(kernel);
      if (fatal) poisonCadKernel(kernel);
      // A trap after a refused allocation (or at the 4 GiB runtime ceiling) is
      // memory exhaustion, not an unexplained crash; the kernel is still lost.
      const reserved = kernel?.wasmMemory?.buffer?.byteLength ?? 0;
      const exhausted = fatal && (error?.cadMemoryExhausted === true || !!cadMemoryExhaustion(kernel) || reserved >= memoryPolicy.runtimeLimitBytes - 128 * 1024 ** 2);
      const code = exhausted ? 'CAD_MEMORY_BUDGET' : fatal ? 'CAD_KERNEL_FATAL' : error.code || 'CAD_ERROR';
      const retire = recycle(true) || code === 'CAD_MEMORY_BUDGET' || reserved>=memoryPolicy.retireBytes;
      const phase = error.cadPhase ?? message.request?.job;
      const messageText = exhausted || error?.cadBooleanMemory === true
        ? cadBooleanMemoryMessage(error?.cadOperandFaces)
        : fatal
        ? 'Die CAD-Berechnung musste beendet werden. Diesen Auftrag beenden und den Fehlerbericht prüfen.'
        : error.message || 'CAD-Workerauftrag fehlgeschlagen.';
      const finishFailure = typeof error.bodyId === 'string' && typeof error.stepId === 'string'
        ? {
            bodyId: error.bodyId,
            stepId: error.stepId,
            ...(Number.isInteger(error.edgeIndex) ? { edgeIndex: error.edgeIndex } : {}),
          }
        : {};
      reply(message, {
        type: 'error',
        recycleWorker: retire || !!error.retryExactUnion,
        ...(fatal ? { kernelLost: true } : {}),
        ...(error.retryExactUnion && !fatal ? { retryExactUnion: error.retryExactUnion } : {}),
        ...(retire && !fatal && service ? { proofs: service.exportProofs() } : {}),
        code,
        feedback: aiFeedback({
          code,
          message: messageText,
          feedback: error.feedback,
          measuredTolerance: error.measuredTolerance,
          allowedTolerance: error.allowedTolerance,
        }, { phase }),
        ...finishFailure,
        phase,
        stack: String(error.stack ?? '').slice(0, 12000),
        message: messageText,
      });
    }
  }
  function receive(message){
    if(closed)return;
    if(message.type==='hostReply'){const pending=hostRequests.get(message.callId);if(!pending||message.id!==pending.message.id||message.generation!==generation||message.revision!==pending.message.revision)return;hostRequests.delete(message.callId);if(message.ok===true)pending.resolve(message.value);else pending.reject(Object.assign(Error(message.message??'Native Berechnung fehlgeschlagen.'),{code:message.code??'CAD_HOST_ERROR',feedback:message.feedback}));return;}
    if(message.type==='initialize'){
      if(ready)throw Error('CAD-Worker wurde bereits initialisiert.');generation=message.generation;
      // Confirmed input is validated before loading the kernel. No renderer
      // buffers, legacy project or incomplete preview initializes a worker.
      const confirmed=cadProjectSnapshot(message.confirmed);
      ready=Promise.resolve().then(()=>{fonts=validateCadFontLibrary(message.resources?.fonts??[]);return createKernel();}).then(async oc=>{if(closed)throw Error('CAD-Worker wurde geschlossen.');kernel=oc;setCadExactUnions(oc,message.exactUnions??[]);service=createCadService({oc,finish:createCadFinishNative({oc})});service.restoreProofs(message.proofs??[]);router=createCadCommandRouter({oc,service,makeRecipe:makeRecipe?((type,input)=>makeRecipe(oc,type,input,{fonts})):undefined,editRecipe:editRecipe?((node,patch)=>editRecipe(oc,node,patch,{fonts})):undefined});precision=createCadPrecisionNative({oc,service});await service.rebuild(confirmed,{catalogOnly:true});return service;});ready.catch(()=>{});return;
    }
    if(message.type!=='compute'||!ready||message.generation!==generation)return;
    tail=tail.then(()=>compute(message));
  }
  return {receive,dispose:()=>{closed=true;for(const pending of hostRequests.values())pending.reject(Object.assign(Error('Native Worker-Rückfrage abgebrochen.'),{name:'AbortError',code:'ABORTED'}));hostRequests.clear();service?.dispose();},state:()=>({generation,ready:!!service,closed})};
}

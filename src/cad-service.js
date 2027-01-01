import CAPACITY from '../backend/cad-capacity.json' with { type: 'json' };
import {cadNativeMemory} from './cad-native-memory.js';
import {hasOriginalThreadChamfer} from './cad-screw-surfaces.js';
import {buildAssociativeStepDrill} from './cad-step-drill.js';
import {partFaceColors,splitPartSurfaceMesh,hasCurrentPartSurfaceGroups} from './cad-part-properties.js';
import {hasGeometryRefs,isGeometryRef,sameDeferredGeometry} from './cad-geometry-ref.js';
import {cadStepMeshParts} from './cad-step-appearance.js';
import {meshColorsEnabled} from './mesh-appearance.js';
import {createCadDisplayEncoder} from './cad-display-cache.js';
import {cadDisplayStretch,cadDisplayIsometry,cadDisplayDeflectionLevels} from './cad-display-scale.js';
import {isSimplifiedCadDisplay} from './cad-quality.js';
import {cadConstructionStretch} from './cad-construction-scale.js';
import {createCadAnnotationValidator} from './cad-annotations-native.js';
import {buildCadRecipe,constructionTolerance,cadRecipeMinimumFeature,CAD_CONSTRUCTION_TOLERANCE} from './cad-recipes.js';
import {cadAffineVolume,cadBoolean,cadCutMany,cadFuseMany,createCadGroupFusion,cadBounds,validateCadSolid,writeCadBrep,writeValidatedCadBrep,readCadBrep,readValidatedCadBrep,transformCad,cadDisplayMesh,cadExportMesh} from './cad-native-kernel.js';
import {cadKernelFailure} from './cad-kernel-fatal.js';
import {cadProjectSnapshot,isCadProjectReadView,validateAffineMatrix} from './cad-project.js';
import {cadIdentity,multiplyCadMatrices,inverseCadMatrix,cadWorldVertices,cadVertexBounds} from './cad-affine.js';
import {createCadCache} from './cad-worker-client.js';
import {importCadStep,importCadStepAssembly,exportCadStep} from './cad-step-io.js';
import {importStepProject} from './cad-step-project-import.js';
import {exportCadStepProjectAssembly} from './cad-step-assembly-parts.js';
import {cadColorPartsNative,cadUniformSourceStyle} from './cad-analysis-native.js';
import {encodeCadMeshes} from './cad-mesh-formats.js';
import {compactCadMesh} from './cad-mesh-copy-data.js';
import {cadSketchRecipe} from './cad-sketch.js';
import {projectCadPlanarFaceNative,rebindCadWorkplaneNative} from './cad-topology-native.js';
import {analyzeStlHousing,buildStlHousingCad} from './cad-stl-housing.js';
import {repairStlMesh} from './cad-stl-repair.js';
import {partitionCadNative} from './cad-partition-native.js';
import {extractCadNative} from './cad-extraction-native.js';
import {cadGeometryDigest,cadSourceGeometryDigest} from './cad-geometry-digest.js';
import {cadModelingNative,cadProfileModelingNative} from './cad-modeling-native.js';
import {buildAssociativeBoxDrill} from './cad-associative-drill.js';
import {affineCadSketchCircle,affineCadNativeStock} from './cad-drill-stock-native.js';
import {cadDrillSourceProblems,assertCadDrillSourcesReady} from './cad-drill-source-data.js';
import { exportCadExchangeProject } from './cad-exchange-project-export.js';

// This independent service is not enabled in the v4 application. Unsupported
// construction or transformation fails instead of entering a mesh code path.
export function createCadService({oc,maxEntries:entryLimit,maxBytes=64*1024*1024,finish,onConstruct}={}){
  if(!oc)throw new TypeError('OpenCascade-Modul fehlt.');
  // Keep the native handle limit independent of the byte-bounded display and
  // inspection caches. Both need room for a full scene to avoid LRU thrashing.
  const maxEntries=entryLimit??128;
  // STL can carry multiple solids. Unifying very large assemblies into one
  // boolean body exceeds the bounded OCCT working set, so use direct per-body
  // tessellation above this limit and keep single-solid unification for
  // ordinary models.
  const STL_FUSE_BODY_LIMIT=64;
  const groupFusion=createCadGroupFusion(oc,{maxEntries,maxBytes});
  const annotationValidator=createCadAnnotationValidator(oc),displayEnvelope=createCadDisplayEncoder();
  const utf8=new TextEncoder(),cache=createCadCache({maxEntries,maxBytes,dispose:entry=>entry.shape.delete()}),displayCache=createCadCache({maxEntries:entryLimit??CAPACITY.roots,maxBytes}),inspectionCache=createCadCache({maxEntries:entryLimit??CAPACITY.roots,maxBytes}),colorRegionCache=createCadCache({maxEntries,maxBytes}),exportMeshCache=createCadCache({maxEntries,maxBytes}),sourceProofs=createCadCache({maxEntries:5000,maxBytes:4*1024*1024}),constructions=new Map();let disposed=false;
  function alive(signal){if(disposed)throw Error('CAD-Dienst geschlossen.');if(signal?.aborted){const error=Error('CAD-Berechnung abgebrochen.');error.name='AbortError';throw error;}}
  function referenceBounds(node){
    const {min,max}=cadVertexBounds(node.transform,node.mesh.verts,{checkFloat32:true});
    if([...min,...max].some(v=>Math.abs(v)>100000)||min.some((v,k)=>max[k]-v>10000))throw Error('Netzreferenz überschreitet den darstellbaren Arbeitsbereich.');
  }
  function bodyRecord(shape){
    const {brep,stats:{bounds,volume,solids}}=writeValidatedCadBrep(oc,shape);
    return {shape,brep,stats:{bounds:{min:bounds.min,max:bounds.max},volume,solids}};
  }
  function placed(node){
    const {shape:local,stats:{bounds}}=readValidatedCadBrep(oc,node.brep.data);
    try{return affineCadNativeStock(oc,node,bounds)??affineCadSketchCircle(oc,node,bounds)??transformCad(oc,local,node.transform);}
    finally{local.delete();}
  }
  function snapshotNode(node,record){return {...node,brep:{format:'OpenCascade-BRep',data:record.brep,triangulation:false},stats:structuredClone(record.stats)};}
  function tolerance(recipe,world){
    if(!['heart','gear','thread','nut'].includes(recipe?.type))return undefined;
    const amplification=cadConstructionStretch(world),inverseAmplification=cadConstructionStretch(inverseCadMatrix(world));
    if(!Number.isFinite(amplification)||amplification<=0||!Number.isFinite(inverseAmplification)||inverseAmplification<=0)throw Error('CAD-Transformation hat keine nachweisbare Genauigkeitsgrenze.');
    // For every local feature vector v: |A v| >= |v| / ||A^-1||.
    // Use a conservative lower bound even with anisotropic scale or shear,
    // then divide the world error allowance by the full-chain amplification.
    const localFeature=cadRecipeMinimumFeature(recipe),worldFeatureLower=localFeature/inverseAmplification;
    const worldAllowance=constructionTolerance(worldFeatureLower);
    return constructionTolerance(localFeature,Math.min(CAD_CONSTRUCTION_TOLERANCE,worldAllowance/amplification));
  }
  function nodeTolerance(node,world){const required=tolerance(node.recipe,world);if(node.constructionBudget===undefined)return required;if(node.source!=='native'||required===undefined||!Number.isFinite(node.constructionBudget)||node.constructionBudget<2e-7||node.constructionBudget>CAD_CONSTRUCTION_TOLERANCE)throw Error('Ungültiges gespeichertes CAD-Konstruktionsbudget.');return Math.min(required,node.constructionBudget);}
  function construct(node,world,signal,separateChamfer=false){
    alive(signal);cadNativeMemory(oc).check('construct-'+node.recipe?.type);let shape;
    const count=(constructions.get(node.id)??0)+1;constructions.delete(node.id);constructions.set(node.id,count);while(constructions.size>5000)constructions.delete(constructions.keys().next().value);onConstruct?.({id:node.id,source:node.source,type:node.recipe?.type});
    try{
      if(node.source==='native')shape=buildCadRecipe(oc,node.recipe,{affineTransform:(s,m)=>transformCad(oc,s,m),constructionBudget:nodeTolerance(node,world),separateChamfer});
      else if(node.source==='step'){
        // Keep the triangulation-free source. The native reader already
        // checked topology and measured this exact body.
        const {shape:loaded,stats:{bounds:{min,max},volume,solids}}=readValidatedCadBrep(oc,node.brep.data);
        return {shape:loaded,brep:node.brep.data,stats:{bounds:{min,max},volume,solids}};
      }
      else if(node.drill)shape=node.drill.version===3?buildAssociativeStepDrill(oc,node.children[0],node.drill):buildAssociativeBoxDrill(oc,node.children[0],node.drill);
      else{
        if(node.source==='modeling'){
          if(node.modeling.sourceSignature&&cadSourceGeometryDigest(node.children[0])!==node.modeling.sourceSignature)throw Object.assign(Error('Die Originalgeometrie wurde geändert. Die Bearbeitungsfläche erneut wählen.'),{code:'CAD_MODELING_REFERENCE_CHANGED'});
          const {sourceSignature,version,...operation}=node.modeling;
          if(['loft','sweep'].includes(operation.kind)){
            const profiles=node.children.map(child=>({sketch:child.recipe.sketch,frame:child.transform}));
            shape=cadProfileModelingNative(oc,operation.kind==='loft'?{...operation,profiles}:{kind:'sweep',profile:profiles[0],path:operation.path});
          }else{
            const child=node.children[0],local=readCadBrep(oc,child.brep.data);let input;
            try{input=transformCad(oc,local,child.transform);shape=cadModelingNative(oc,input,operation);}finally{input?.delete();local.delete();}
          }
        }else if(['partition','extraction'].includes(node.source)){const child=node.children[0];if(child.suppressed)throw Error('Die Teilung benötigt eine aktive Originalquelle.');const local=readCadBrep(oc,child.brep.data);try{shape=transformCad(oc,local,child.transform);}finally{local.delete();}}else{
        const children=node.children.filter(child=>!child.suppressed),holeGroup=node.children.every(child=>!child.solid),solids=holeGroup?children:children.filter(child=>child.solid),holes=holeGroup?[]:children.filter(child=>!child.solid);
        if(!solids.length)throw Error('CAD-Gruppe benötigt mindestens eine aktive Körperquelle.');
        const operands=[];
        try{
          for(const child of solids)operands.push(placed(child));
          if(operands.length===1)shape=operands.shift();
          else if(node.operation==='intersection'){
            shape=operands.shift();for(const operand of operands){const combined=cadBoolean(oc,'intersection',shape,operand);shape.delete();shape=combined;}
          }else shape=groupFusion.fuse(operands);
        }finally{operands.forEach(operand=>operand.delete());}
        const cutters=[];
        try{
          for(const hole of holes)cutters.push(placed(hole));
          if(cutters.length){let cut;
            try{cut=cadCutMany(oc,shape,cutters);}catch(error){if(cadKernelFailure(oc,error).code==='CAD_KERNEL_FATAL')throw error;if(cutters.length<2)throw error;
              // Preserve the proven sequential path for native batch failures.
              for(const cutter of cutters){const next=cadBoolean(oc,'difference',shape,cutter);shape.delete();shape=next;}cut=null;
            }
            if(cut){shape.delete();shape=cut;}
          }
        }finally{cutters.forEach(cutter=>cutter.delete());}
        }
        if(node.extraction){const selected=extractCadNative(oc,shape,node.extraction);shape.delete();shape=selected;}
        if(node.partition){const divided=partitionCadNative(oc,shape,node.partition);shape.delete();shape=divided;}
        if(node.finish){if(typeof finish!=='function')throw Error('CAD-Kantenoperationen mit Herkunftszuordnung sind noch nicht angebunden.');const finished=finish(shape,node.finish,node);if(finished===shape)throw Error('CAD-Kantenprüfer muss einen eigenen Ergebniskörper liefern.');try{validateCadSolid(oc,finished);}catch(error){finished.delete();throw error;}shape.delete();shape=finished;}
      }
      return bodyRecord(shape);
    }catch(error){shape?.delete();error.message+=' ['+node.name+']';throw error;}
  }
  function sourceKey(node,budget){
    if(node.source==='native')return JSON.stringify(['native',oc.formnaroRuntimeVersion??'unversioned',node.recipe.type==='thread'?'thread-ridge-v4':'screw-sections-8-v3',node.recipe,budget],(_key,value)=>value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])):value);
    if(node.source==='step')return JSON.stringify(['step',node.brep.data]);
    return JSON.stringify([node.source,node.operation,node.partition,node.extraction,node.modeling,node.finish,node.drill,node.children.map(child=>[node.finish?child.id:null,child.brep.data,child.transform,child.solid,!!child.suppressed,...(node.source==='modeling'?[child.recipe]:[])])]);
  }
  // Trimming the ridge first can change face order. Reproduce the original
  // cut order on existing threads. Both routes rebuild from the recipe and
  // have separate native cache keys and eviction proofs.
  function cached(node,world,signal,matchStored=true){
    const key=sourceKey(node,nodeTolerance(node,world));
    const stored=matchStored&&node.source==='native'&&node.recipe.type==='thread'&&node.brep?.data;
    if(!stored)return cachedVariant(node,world,signal,key);
    const previousKey=key+'-separate-chamfer';
    if(cache.get(key)?.brep===stored||!hasOriginalThreadChamfer(stored,node.recipe.params))
      return cachedVariant(node,world,signal,key);
    try{
      return cachedVariant(node,world,signal,previousKey,true);
    }catch(error){
      const failure=cadKernelFailure(oc,error);
      if(failure.code!=='CAD_THREAD_VOLUME')throw failure;
    }
    return cachedVariant(node,world,signal,key);
  }
  function cachedVariant(node,world,signal,key,separateChamfer=false){
    let entry=cache.get(key),owned=false;
    if(!entry){
      const proofKey=cadGeometryDigest(key),proof=sourceProofs.get(proofKey);
      // A private native proof permits reading a finished unchanged BRep after
      // shape eviction. Caller-provided geometry alone never establishes proof.
      // Recipe/budget and every stored BRep byte must match the native result.
      // Rebuild callers only need a snapshot. Re-reading every evicted shape
      // here thrashes the native LRU on assemblies larger than maxEntries.
      if(proof&&node.brep?.data&&cadGeometryDigest(node.brep.data)===proof.brepDigest)
        return {entry:{brep:node.brep.data,stats:proof.stats},release(){}};
      entry=construct(node,world,signal,separateChamfer);
      const evidence={brepDigest:cadGeometryDigest(entry.brep),stats:structuredClone(entry.stats)};
      sourceProofs.set(proofKey,evidence,utf8.encode(proofKey+JSON.stringify(evidence)).length);
      const cost=utf8.encode(key).length+utf8.encode(entry.brep).length;try{if(!cache.set(key,entry,Math.max(1,cost)))owned=true;}catch(error){entry.shape.delete();throw error;}
    }
    return {entry,release:()=>{if(owned)entry.shape.delete();}};
  }
  function nativeNode(recipe,{id=globalThis.crypto.randomUUID(),name=recipe.type,transform=cadIdentity(),solid=true,...metadata}={}){
    alive();validateAffineMatrix(transform);
    for(const key of Object.keys(metadata))if(!['color','opacity','multicolor','hidden','locked','suppressed','layerId','folderId','metadata','constructionBudget'].includes(key))throw Error('Unbekannte CAD-Objekteigenschaft: '+key);
    const node={id,kind:'cad',name,solid,source:'native',recipe:structuredClone(recipe),transform:[...transform],...metadata};
    const {entry,release}=cached(node,transform);try{return snapshotNode(node,entry);}finally{release();}
  }
  function stepNode(bytes,{id=globalThis.crypto.randomUUID(),name='STEP-Körper',transform=cadIdentity(),solid=true,...metadata}={}){
    alive();validateAffineMatrix(transform);
    for(const key of Object.keys(metadata))if(!['color','opacity','hidden','locked','layerId','folderId','metadata'].includes(key))throw Error('Unbekannte STEP-Objekteigenschaft: '+key);
    return {id,kind:'cad',name,solid,source:'step',transform:[...transform],...metadata,...importCadStep(oc,bytes)};
  }
  function stepAssembly(project,bytes,options={},stepMesh){
    // C1-C5: the reader owns native validation and returns either world-baked
    // bodies (old runtime) or a definition-aware occurrence tree (new runtime).
    // The project mapping lives in its own module and accepts both contracts.
    alive();
    const prepare=stepMesh && ((source,checked)=>stepMesh.start(source,checked,displayCache));
    const tree=importCadStepAssembly(oc,bytes,(brep,{shape,checkedBrep,stats:{bounds:{min,max},volume,solids}})=>{
      stepMesh?.accept(checkedBrep,displayCache);
      const key=sourceKey({source:'step',brep:{data:brep}});
      const cost=utf8.encode(key).length+utf8.encode(brep).length;
      return cache.set(key,{shape,brep,stats:{bounds:{min,max},volume,solids}},cost);
    },prepare);
    return importStepProject(project,tree,options);
  }
  function stlHousingNode(mesh,{id=globalThis.crypto.randomUUID(),name='STL-Gehäuse',transform=cadIdentity(),solid=true,...metadata}={},repair={}){
    alive();validateAffineMatrix(transform);
    for(const key of Object.keys(metadata))if(!['color','opacity','hidden','locked','layerId','folderId','metadata'].includes(key))throw Error('Unbekannte STL-CAD-Objekteigenschaft: '+key);
    if(!repair||typeof repair!=='object'||Array.isArray(repair)||Object.keys(repair).some(key=>!['enabled','fillSmallHoles'].includes(key))||['enabled','fillSmallHoles'].some(key=>repair[key]!==undefined&&typeof repair[key]!=='boolean'))throw Error('Ungültige STL-Reparaturoption.');
    const fixed=repair.enabled?repairStlMesh(mesh,{fillSmallHoles:repair.fillSmallHoles??false}):null;
    const parameters=analyzeStlHousing(fixed?.mesh??mesh),{quality,...geometry}=buildStlHousingCad(oc,parameters);
    const measure=value=>Number(value.toFixed(5)),faceted=quality.method==='native-planar-STL-faces',surfaceNote=faceted?`STL-Flächen als native CAD-Ebenen erhalten; ${quality.splitVertices} zusätzliche topologische Punkte trennen berührende Flächenfächer ohne Koordinatenänderung. Rundungen bleiben facettiert; Kantenabrundungen über solche Facetten können geometrisch ungeeignet sein.`:`${quality.curvedPatches} begrenzte Bézierflächen; ebene Bereiche nativ zusammengefasst. Die einzelnen Flächen sind glatt; Übergänge sind nicht überall tangentenstetig.`,summary=`STL-CAD-Rekonstruktion: Außenmaß ${parameters.size.map(measure).join(' × ')} mm. ${surfaceNote} Oberflächen-Abweichungsgrenze zur STL: ${measure(quality.surfaceBound)} mm (Grenzwert 0,25 mm); kritische Geometrie: ${measure(quality.criticalBound)} mm (Grenzwert 0,10 mm). Volumenabweichung: ${measure(quality.volumeDeviation*100)} %. Ursprüngliche Radien und Konstruktionshistorie werden nicht wiederhergestellt. Original-STL bleibt separate Eingabedatei.`;
    const repairNote=fixed?`STL-Reparatur: ${fixed.report.removedDegenerateFaces} Nullflächen und ${fixed.report.removedDuplicateFaces} doppelte Flächen entfernt, ${fixed.report.splitNeighborFaces} kollineare Nachbarkanten geteilt, ${fixed.report.flippedFaces} Flächen ausgerichtet, ${fixed.report.addedFaces} Flächen zum Schließen kleiner Lücken ergänzt. Punkte wurden nicht verschoben. Die CAD-Abweichungsgrenze bezieht sich auf das reparierte Netz.`:'';
    const original=metadata.metadata??{},notes=[original.notes?.slice(0,Math.max(0,3998-summary.length-repairNote.length)),summary,repairNote].filter(Boolean).join('\n');
    return {id,kind:'cad',name,solid,source:'step',transform:[...transform],...metadata,metadata:{...original,notes},...geometry};
  }
  function cachedSource(node,world=node.transform){
    if(node.source==='step')return cache.get(sourceKey(node));
    if(node.source!=='native'||node.recipe?.type!=='thread')return;
    const key=sourceKey(node,nodeTolerance(node,world));
    let entry=cache.get(key);
    if(entry?.brep!==node.brep.data)entry=cache.get(key+'-separate-chamfer');
    if(entry?.brep===node.brep.data)return entry;
  }
  function linearPart(world) {
    const linear=[...world];
    linear[12]=linear[13]=linear[14]=0;
    return linear;
  }
  function isTranslation(linear) {
    return linear.every((value,index)=>value===(index%5===0?1:0));
  }
  function inspectionKey(data,linear) {
    // Reuse the immutable BRep string instead of keeping a second, JSON-escaped
    // copy for translations. Reserve the JSON array prefix for all other keys.
    return isTranslation(linear) && typeof data==='string' && !data.startsWith('[')
      ? data : JSON.stringify([data,linear]);
  }
  function localInspection({bounds:{min,max},volume,solids}) {
    const localBounds={min:[...min],max:[...max],size:min.map((v,i)=>max[i]-v),center:min.map((v,i)=>(max[i]+v)/2)};
    return {localBounds,worldBounds:{...localBounds},volume,solids};
  }
  function inspectRigidPlacement(node,world,linear,validated){
    if(!cadDisplayIsometry(linear))return;
    const determinant=linear[0]*(linear[5]*linear[10]-linear[9]*linear[6])
      -linear[4]*(linear[1]*linear[10]-linear[9]*linear[2])
      +linear[8]*(linear[1]*linear[6]-linear[5]*linear[2]);
    if(determinant<=0)return;
    // A rigid placement preserves the solid's topology. Only reuse results
    // proved by this worker for the same BRep. A saved or supplied BRep still
    // goes through the native reader and solid validation on a cold cache.
    const cached=validated??cachedSource(node,world);
    const {shape:local, stats}=cached??readValidatedCadBrep(oc,node.brep.data);
    let transform,builder,placed;
    try{
      const record=localInspection(stats);
      if(isTranslation(linear))return record;
      const {localBounds,volume,solids}=record;
      transform=new oc.gp_Trsf();
      transform.SetValues(...[0,1,2].flatMap(row=>[linear[row],linear[4+row],linear[8+row],0]));
      builder=new oc.BRepBuilderAPI_Transform(local,transform,false,false);
      placed=builder.Shape();
      return {localBounds,worldBounds:cadBounds(oc,placed),volume:cadAffineVolume(volume,linear),solids};
    }finally{placed?.delete();builder?.delete();transform?.delete();if(!cached)local.delete();}
  }
  function inspect(node,world=node.transform,retainPlacement=false){
    if(isGeometryRef(node.brep))throw Object.assign(Error('Geometrie für native Prüfung zuerst laden.'),{code:'GEOMETRY_NOT_LOADED'});
    alive();cadNativeMemory(oc).check('inspection');world=validateAffineMatrix(world);
    // Translation preserves native topology, volume and exact extrema. Cache
    // only native proofs, keyed by the full BRep bytes and linear
    // map; caller-supplied stats never establish a geometry proof.
    const linear=linearPart(world);
    const key=inspectionKey(node.brep.data,linear);
    let record=inspectionCache.get(key);
    // Keep a compact translation-independent proof for large rebuilds across
    // normal worker retirement. A different linear map or BRep must miss.
    // The namespace is disjoint from recipe construction proof keys.
    const digest=retainPlacement?cadGeometryDigest(key):null,placementKey=digest?'placement:'+digest:null;
    if(!record&&placementKey)record=sourceProofs.get(placementKey)?.stats;
    if(!record){
      record=inspectRigidPlacement(node,world,linear);
      if(!record){const {shape:local,stats:{bounds:localBounds}}=readValidatedCadBrep(oc,node.brep.data);let placed;
        try{placed=transformCad(oc,local,linear);const checked=validateCadSolid(oc,placed);record={localBounds,worldBounds:checked.bounds,volume:checked.volume,solids:checked.solids};}
        finally{placed?.delete();local.delete();}
      }
      inspectionCache.set(key,record,utf8.encode(key).length+512);
    }
    if(placementKey&&!sourceProofs.get(placementKey)){
      const proof={brepDigest:digest,stats:record};
      sourceProofs.set(placementKey,proof,utf8.encode(placementKey+JSON.stringify(proof)).length);
    }
    const result=structuredClone(record),bounds=result.worldBounds;
    bounds.min=bounds.min.map((v,k)=>v+world[12+k]);bounds.max=bounds.max.map((v,k)=>v+world[12+k]);bounds.center=bounds.center.map((v,k)=>v+world[12+k]);
    return result;
  }
  // Private to rebuild: visit() has just replaced the supplied stats with
  // native evidence for these exact bytes. Public inspect() must never trust
  // a caller's stats. Pure translations need no second OCCT read or digest.
  function rebuiltBounds(built,retainPlacement) {
    const linear=linearPart(built.transform);
    if(!isTranslation(linear))return inspect(built,built.transform,retainPlacement).worldBounds;
    cadNativeMemory(oc).check('inspection');
    const key=inspectionKey(built.brep.data,linear);
    let record=inspectionCache.get(key);
    if(!record){
      record=localInspection(built.stats);
      inspectionCache.set(key,record,utf8.encode(key).length+512);
    }
    const {min,max,size}=record.localBounds;
    const translate=(v,k)=>v+built.transform[12+k];
    return {min:min.map(translate),max:max.map(translate),size};
  }
  function checkAttachedSketchFace(project, baseline) {
    const attachment=project.attachedSketch;
    if(!attachment)return project;
    if(JSON.stringify(attachment.sketch)!==JSON.stringify(baseline?.attachedSketch?.sketch)){
      const profile=buildCadRecipe(oc,cadSketchRecipe(attachment.sketch));
      profile.delete();
    }
    const reference=attachment.workplane.reference;
    if(!reference)return project;
    const support=project.nodes.find(node=>node.id===reference.objectId);
    if(isGeometryRef(support.brep))return project;
    const previous=baseline?.nodes.find(node=>node.id===support.id);
    if(previous?.brep.data===support.brep.data &&
        JSON.stringify(baseline.attachedSketch?.workplane.reference)===JSON.stringify(reference))return project;
    const {point,normal}=reference.topology.anchor, shape=readCadBrep(oc,support.brep.data);
    try {
      if(projectCadPlanarFaceNative(oc,shape,point,{normal,tolerance:1e-6}).length!==1)
        throw Object.assign(Error('Die Bezugsfläche der gebundenen Skizze wurde geändert. Wähle die Fläche erneut.'),{code:'CAD_SKETCH_FACE_LOST'});
    } finally {shape.delete();}
    return project;
  }
  async function rebuild(project,{signal,progress,baseline,promotedThreads,catalogOnly=false,restoreUnresolvedSources=false}={}){
    alive(signal);const draft=cadProjectSnapshot(project),total=draft.nodes.length;let completed=0;
    function visit(node,parent){
      alive(signal);if(node.kind!=='cad'){referenceBounds(node);return node;}
      const world=multiplyCadMatrices(parent,node.transform);
      // Promoting an already inspected thread is a change of parent only.
      // Match the complete source of the confirmed group, including its exact
      // placed BRep and recipe. Never seed the recipe-construction proof cache.
      const promoted = promotedThreads?.get(node.id);
      if (promoted && JSON.stringify(promoted) === JSON.stringify(node)) {
        if (inspectionCache.get(inspectionKey(node.brep.data, linearPart(world)))) {
          const {localBounds, volume, solids} = inspect(node, cadIdentity());
          return {...node, stats: {bounds: {min: localBounds.min, max: localBounds.max}, volume, solids}};
        }
      }
      if(node.extraction&&cadSourceGeometryDigest(node.children[0])!==node.extraction.sourceSignature){const error=Error('Die Originalgeometrie wurde geändert. Körper erneut herauslösen.');error.code='CAD_REEXTRACT_REQUIRED';throw error;}
      if(node.children)node.children=node.children.map(child=>visit(child,node.extraction?.constructionFrame??world));
      if(restoreUnresolvedSources&&cadDrillSourceProblems({nodes:[node]},{includeHidden:true}).length){
        const preserved=readCadBrep(oc,node.brep.data);try{const record=bodyRecord(preserved);record.brep=node.brep.data;return snapshotNode(node,record);}finally{preserved.delete();}
      }
      const {entry,release}=cached(node,world,signal);
      try{return snapshotNode(node,entry);}finally{release();}
    }
    const nodes=[];
    for(const node of draft.nodes){
      if(hasGeometryRefs(node)){
        if(!catalogOnly&&!sameDeferredGeometry(baseline?.nodes.find(n=>n.id===node.id),node))
          throw Object.assign(Error('Geänderte Geometrie vor dem Aufbau laden.'),{code:'GEOMETRY_NOT_LOADED'});
        nodes.push(node);progress?.(++completed/Math.max(1,total));continue;
      }
      const built=visit(node,cadIdentity());
      if(built.kind==='cad'){
        const bounds=rebuiltBounds(built,total>maxEntries);
        if([...bounds.min,...bounds.max].some(v=>Math.abs(v)>100000)||bounds.size.some(v=>v<.01||v>10000))
          throw Error('CAD-Körper überschreitet den zulässigen Arbeitsbereich.');
      }
      nodes.push(annotationValidator.rebindRoot(built));progress?.(++completed/Math.max(1,total));await Promise.resolve();
    }
    return checkAttachedSketchFace(rebindCadWorkplaneNative(oc,{...draft,nodes},{baseline}),baseline);
  }
  /** Explicit parameter updates visit only selected source branches. Every
   * geometry edit is already collected before this single bottom-up traversal.
   * afterNode changes only its final affine placement using fresh native bounds.
   * Persisted strict budgets cover any not-yet-known ancestor resize. */
  async function rebuildSubset(project,{baseline,rootIds,touchedIds,geometryIds,afterNode,beforeNode,nodeOrder,signal,progress}={}){
    alive(signal);if(!baseline||!Array.isArray(rootIds)||new Set(rootIds).size!==rootIds.length||!Array.isArray(touchedIds)||!Array.isArray(geometryIds)||afterNode!==undefined&&typeof afterNode!=='function'||beforeNode!==undefined&&typeof beforeNode!=='function'||nodeOrder!==undefined&&(!Array.isArray(nodeOrder)||new Set(nodeOrder).size!==nodeOrder.length))throw Error('Gezielter CAD-Aufbau benötigt bestätigte Quellen und einen vollständigen Änderungsplan.');
    const draft=cadProjectSnapshot(project),before=cadProjectSnapshot(baseline),roots=new Set(rootIds),touched=new Set(touchedIds),geometry=new Set(geometryIds),budgets=new Map();
    if(JSON.stringify(draft.nodes.map(n=>n.id))!==JSON.stringify(before.nodes.map(n=>n.id))||rootIds.some(id=>!draft.nodes.some(n=>n.id===id&&n.kind==='cad')))throw Error('Gezielter CAD-Aufbau darf keine Teile ersetzen oder entfernen.');
    for(let i=0;i<draft.nodes.length;i++)if(!roots.has(draft.nodes[i].id)&&JSON.stringify(draft.nodes[i])!==JSON.stringify(before.nodes[i]))throw Error('Ein unbeteiligtes Teil wurde im gezielten CAD-Aufbau geändert.');
    // Reused native sources retain the construction proof of the confirmed
    // placement. A later affine edit can require a tighter bound even when
    // its persisted refinement budget and recipe have not changed. Include
    // every descendant: an untouched sibling can inherit an ancestor resize.
    function baselineBudgets(node,parent){
      alive(signal);if(node.kind!=='cad')return;const world=multiplyCadMatrices(parent,node.transform),budget=nodeTolerance(node,world);
      if(budget!==undefined)budgets.set(node.id,budget);
      for(const child of node.children??[])baselineBudgets(child,node.extraction?.constructionFrame??world);
    }
    for(const root of before.nodes)if(roots.has(root.id))baselineBudgets(root,cadIdentity());
    async function build(node,parent,target){
      alive(signal);if(beforeNode){node=await beforeNode(node,{project:draft,target,parentWorld:parent,world:multiplyCadMatrices(parent,node.transform)})??node;alive(signal);}
      const world=multiplyCadMatrices(parent,node.transform);let built=node;
      if(geometry.has(node.id)){const budget=nodeTolerance(node,world),{entry,release}=cached(node,world,signal,false);try{built=snapshotNode(node,entry);if(budget!==undefined)budgets.set(node.id,budget);}finally{release();}}
      if(afterNode)built=await afterNode(built,{parentWorld:parent,world});alive(signal);return built;
    }
    async function visit(node,parent,target){
      alive(signal);if(!touched.has(node.id))return node;if(node.kind!=='cad')throw Error('Gezielte native Maße benötigen CAD-Quellen.');
      const world=multiplyCadMatrices(parent,node.transform);
      if(node.extraction&&cadSourceGeometryDigest(node.children[0])!==node.extraction.sourceSignature)throw Object.assign(Error('Die Originalgeometrie wurde geändert. Körper erneut herauslösen.'),{code:'CAD_REEXTRACT_REQUIRED'});
      if(node.children){const next=[];for(const child of node.children)next.push(await visit(child,node.extraction?.constructionFrame??world,{rootId:target.rootId,path:[...target.path,child.id]}));node.children=next;}
      return build(node,parent,target);
    }
    if(nodeOrder!==undefined){
      const indexed=new Map(),rank=new Map(nodeOrder.map((id,index)=>[id,index]));
      function index(node,target,parent){indexed.set(node.id,{node,target,parent});for(const child of node.children??[])index(child,{rootId:target.rootId,path:[...target.path,child.id]},node.id);}
      for(const root of draft.nodes)if(root.kind==='cad')index(root,{rootId:root.id,path:[]},null);
      if(nodeOrder.some(id=>!indexed.has(id))||[...touched].some(id=>!rank.has(id)))throw Error('Unvollständige native Abhängigkeitsreihenfolge.');
      for(const [id,entry]of indexed)if(touched.has(id)&&entry.parent&&touched.has(entry.parent)&&rank.get(id)>=rank.get(entry.parent))throw Error('CAD-Quellen müssen vor ihrem abhängigen Körper aufgebaut werden.');
      function parentWorld(entry){if(!entry.parent)return cadIdentity();const parent=indexed.get(entry.parent);return parent.node.extraction?.constructionFrame??multiplyCadMatrices(parentWorld(parent),parent.node.transform);}
      for(const id of nodeOrder){if(!touched.has(id))continue;const entry=indexed.get(id);if(!roots.has(entry.target.rootId)||entry.node.kind!=='cad')throw Error('Ungültiges natives Abhängigkeitsziel.');if(entry.node.extraction&&cadSourceGeometryDigest(entry.node.children[0])!==entry.node.extraction.sourceSignature)throw Object.assign(Error('Die Originalgeometrie wurde geändert. Körper erneut herauslösen.'),{code:'CAD_REEXTRACT_REQUIRED'});const built=await build(entry.node,parentWorld(entry),entry.target),siblings=entry.parent?indexed.get(entry.parent).node.children:draft.nodes;siblings[siblings.findIndex(n=>n.id===id)]=built;entry.node=built;}
    }
    let completed=0;for(let i=0;i<draft.nodes.length;i++)if(roots.has(draft.nodes[i].id)){if(nodeOrder===undefined)draft.nodes[i]=await visit(draft.nodes[i],cadIdentity(),{rootId:draft.nodes[i].id,path:[]});const checked=inspect(draft.nodes[i]);if([...checked.worldBounds.min,...checked.worldBounds.max].some(v=>Math.abs(v)>100000)||checked.worldBounds.size.some(v=>v<.01||v>10000))throw Error('CAD-Körper überschreitet den zulässigen Arbeitsbereich.');draft.nodes[i]=annotationValidator.rebindRoot(draft.nodes[i]);progress?.(++completed/Math.max(1,roots.size));await Promise.resolve();}
    function precision(node,parent){if(node.kind!=='cad')return;const world=multiplyCadMatrices(parent,node.transform),used=budgets.get(node.id),required=nodeTolerance(node,world);if(used!==undefined&&used>required*(1+1e-12))throw Error('Das fertige CAD-Maß benötigt eine feinere Konstruktion als das einmalig gebaute Ergebnis.');for(const child of node.children??[])precision(child,node.extraction?.constructionFrame??world);}
    for(const root of draft.nodes)if(roots.has(root.id))precision(root,cadIdentity());
    return checkAttachedSketchFace(rebindCadWorkplaneNative(oc,draft,{baseline:before}),before);
  }
  function display(project,quality={deflection:.02,angleDegrees:8},{colored=false,knownMeshes,ids,timings,primeScene=false}={}){
    alive();cadNativeMemory(oc).check('display');const draft=isCadProjectReadView(project)?project:cadProjectSnapshot(project),result=[];
    if(knownMeshes!==undefined&&(!Array.isArray(knownMeshes)||knownMeshes.length>CAPACITY.roots||knownMeshes.some(t=>typeof t!=='string'||!/^cad-mesh-[1-9]\d{0,15}$/.test(t))))throw Error('Ungültige CAD-Anzeigeverweise.');
    if(ids!==undefined&&(!Array.isArray(ids)||ids.length>CAPACITY.roots||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||!draft.nodes.some(n=>n.id===id))))throw Error('Ungültige Teilauswahl für die Darstellung.');
    const mark=()=>timings?performance.now():0;
    const record=(name,start)=>{if(timings)timings[name]=(timings[name]??0)+performance.now()-start;};
    const known=knownMeshes===undefined?null:new Set(knownMeshes),included=ids===undefined?null:new Set(ids);
    // The simplified preset meshes the finished body directly. This keeps
    // native face indices and avoids reconstructing boolean source regions.
    const simplified=colored&&isSimplifiedCadDisplay(quality);
    for(const node of draft.nodes){
      if(included&&!included.has(node.id))continue;
      if(node.kind!=='cad'){referenceBounds(node);result.push({id:node.id,kind:node.kind,transform:node.transform,mesh:structuredClone(node.mesh),...(partFaceColors(node).length?{faceColors:partFaceColors(node)}:{})});continue;}
      const sourceColors=colored&&!simplified&&node.solid&&node.multicolor&&node.children&&!hasCurrentPartSurfaceGroups(node);
      const uniformStyle=sourceColors?cadUniformSourceStyle(node):null;
      if(sourceColors&&!uniformStyle){
        const linear=[...node.transform];linear[12]=linear[13]=linear[14]=0;
        const colorSource=value=>[value.brep.data,value.transform,value.name,value.color,value.opacity,value.solid,!!value.suppressed,!!value.multicolor,value.children?.map(colorSource)];
        const placementStart=mark();
        const localQuality={deflection:cadDisplayDeflectionLevels((quality.deflection??.02)/(1+1e-9))[0],angleDegrees:quality.angleDegrees??8};
        const placementKey=JSON.stringify(['colored-placement',colorSource({...node,transform:cadIdentity()}),localQuality]),previous=displayCache.get(placementKey);
        let placedMeshes,displayTransform;
        if(previous){
          const sameFrame=linear.every((v,i)=>v===previous.frame[i]),delta=sameFrame?cadIdentity():multiplyCadMatrices(linear,inverseCadMatrix(previous.frame));
          if(cadDisplayIsometry(delta)){for(let k=0;k<3;k++)delta[12+k]=node.transform[12+k];placedMeshes=previous.meshes;displayTransform=delta;}
        }
        record('cacheLookupMs',placementStart);
        if(placedMeshes){for(const part of placedMeshes){const {mesh,...style}=part;result.push({id:node.id,rootId:node.id,kind:'cad',...style,...displayEnvelope(mesh,known),transform:[...displayTransform]});}continue;}
        // Keep the native world-space partition on a genuine stretch/shear.
        // Reserve more than the isometry roundoff admitted above, so reusing
        // an existing frame cannot exceed the chosen world deflection.
        const lookupStart=mark();
        const localNode={...node,transform:linear},key=JSON.stringify(['colored',colorSource(localNode),localQuality]);let meshes=displayCache.get(key);record('cacheLookupMs',lookupStart);
        if(!meshes){const colorStart=mark(),parts=cadColorPartsNative(oc,localNode,{display:true,regionCache:colorRegionCache});record('colorPartitionMs',colorStart);try{meshes=parts.map(part=>{
          const partLookupStart=mark();
          const brep=part.displayBrep??writeCadBrep(oc,part.shape),meshKey=JSON.stringify([brep,localQuality]);let mesh=displayCache.get(meshKey);record('cacheLookupMs',partLookupStart);
          if(!mesh){const tessStart=mark();mesh=cadDisplayMesh(oc,part.shape,localQuality);record('tessellationMs',tessStart);const bytes=utf8.encode(meshKey).length+[mesh.vertices,mesh.normals,mesh.triangles,mesh.faceGroups].reduce((n,values)=>n+values.length*8,0);displayCache.set(meshKey,mesh,Math.max(1,bytes));}
          return {color:part.color,opacity:part.opacity,name:part.name,mesh};
        });const bytes=utf8.encode(key).length+meshes.reduce((sum,part)=>sum+[part.mesh.vertices,part.mesh.normals,part.mesh.triangles,part.mesh.faceGroups].reduce((n,values)=>n+values.length*8,0),0);displayCache.set(key,meshes,Math.max(1,bytes));}finally{parts.forEach(part=>part.shape.delete());}}
        const placementBytes=utf8.encode(placementKey).length+512+meshes.reduce((sum,part)=>sum+[part.mesh.vertices,part.mesh.normals,part.mesh.triangles,part.mesh.faceGroups].reduce((n,values)=>n+values.length*8,0),0);displayCache.set(placementKey,{frame:linear,meshes},Math.max(1,placementBytes));
        const transform=cadIdentity();for(let k=0;k<3;k++)transform[12+k]=node.transform[12+k];
        for(const part of meshes){const {mesh,...style}=part;result.push({id:node.id,rootId:node.id,kind:'cad',...style,...displayEnvelope(mesh,known),transform:[...transform]});}continue;
      }
      const lookupStart=mark();
      const [deflection,finer]=cadDisplayDeflectionLevels((quality.deflection??.02)/cadDisplayStretch(node.transform));
      const localQuality={deflection,angleDegrees:quality.angleDegrees??8},key=JSON.stringify([node.brep.data,localQuality]);
      let mesh=displayCache.get(key);
      if(!mesh&&finer!==undefined)mesh=displayCache.get(JSON.stringify([node.brep.data,{...localQuality,deflection:finer}]));
      record('cacheLookupMs',lookupStart);
      if(!mesh){
        const readStart=mark(),source=cachedSource(node),validated=source??readValidatedCadBrep(oc,node.brep.data),shape=validated.shape;
        record('brepReadMs',readStart);
        try{
          // Opening a package also needs exact bounds. Record the native
          // result before tessellation, using the same key as inspect().
          if(primeScene){
            const linear=linearPart(node.transform);
            const record=inspectRigidPlacement(node,node.transform,linear,validated);
            if(record){
              const placementKey=inspectionKey(node.brep.data,linear);
              inspectionCache.set(placementKey,record,utf8.encode(placementKey).length+512);
            }
          }
          const tessStart=mark();mesh=cadDisplayMesh(oc,shape,localQuality);record('tessellationMs',tessStart);
          const bytes=utf8.encode(key).length+[mesh.vertices,mesh.normals,mesh.triangles,mesh.faceGroups].reduce((n,values)=>n+values.length*8,0);
          displayCache.set(key,mesh,Math.max(1,bytes));
        }finally{if(!source)shape.delete();}
      }
      const faceColors=simplified||uniformStyle?[]:partFaceColors(node);
      result.push({id:node.id,kind:'cad',transform:node.transform,...(uniformStyle?{rootId:node.id,...uniformStyle}:{}),...(faceColors.length?{faceColors}:{}),...displayEnvelope(mesh,known)});
    }
    return result;
  }
  // Reference queries retain the original BRep domains even when an exact
  // analytic working extrusion is used for CSG or production export.
  function worldShape(node){alive();if(node.kind!=='cad')throw Error('Netzreferenzen sind keine CAD-Produktionsteile.');return placed(node);}
  function productionNodes(project,{ids}={}){
    alive();const draft=cadProjectSnapshot(project);
    if(ids!==undefined&&(!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length||ids.some(id=>!draft.nodes.some(n=>n.id===id))))throw Error('Ungültiger CAD-Exportumfang.');
    const layers=new Map(draft.layers.map(layer=>[layer.id,layer])),folders=new Map(draft.folders.map(folder=>[folder.id,folder]));
    function visible(node){if(node.hidden||layers.get(node.layerId)?.hidden)return false;let id=node.folderId;while(id){const folder=folders.get(id);if(folder.hidden)return false;id=folder.parentId;}return true;}
    const nodes=draft.nodes.filter(node=>node.kind==='cad'&&node.solid&&!node.suppressed&&visible(node)&&(!ids||ids.includes(node.id)));
    assertCadDrillSourcesReady(draft,{ids:nodes.map(node=>node.id)});return nodes;
  }
  function exportMesh(shape,quality){
    const key=JSON.stringify([writeCadBrep(oc,shape),quality]);let mesh=exportMeshCache.get(key);
    if(!mesh){mesh=cadExportMesh(oc,shape,quality);const bytes=utf8.encode(key).length+[mesh.vertices,mesh.triangles,mesh.faceGroups].reduce((sum,values)=>sum+values.length*8,0);exportMeshCache.set(key,mesh,Math.max(1,bytes));}
    return structuredClone(mesh);
  }
  function exportMeshes(project,quality={deflection:.01,angleDegrees:5},{ids}={}){
    const outputs=[];
    for(const node of productionNodes(project,{ids})){const parts=cadColorPartsNative(oc,node,{regionCache:colorRegionCache});try{for(const part of parts)for(const output of cadStepMeshParts(part,exportMesh(part.shape,quality)))outputs.push({id:node.id,...output});}finally{parts.forEach(part=>part.shape.delete());}}
    return outputs;
  }
  function exportStep(project,{ids,stepAssembly=false}={}){
    const nodes=productionNodes(project,{ids});
    if(stepAssembly)return exportCadStepProjectAssembly(oc,project,nodes);
    const parts=[];
    try{
      for(const node of nodes)parts.push(...cadColorPartsNative(oc,node,{regionCache:colorRegionCache}));
      return exportCadStep(oc,parts);
    }finally{
      parts.forEach(part=>part.shape.delete());
    }
  }
  function exportExchange(project, { ids } = {}) {
    alive();
    return exportCadExchangeProject(oc, project, { ids }).then((result) => ({
      data: result.archive,
      extension: 'fnexchange',
      mime: 'application/zip',
      mapping: result.mapping,
    }));
  }
  function meshExportParts(project,{ids,includeReferences=false,meshColorParts}={}){
    const draft=cadProjectSnapshot(project),layers=new Map(draft.layers.map(v=>[v.id,v])),folders=new Map(draft.folders.map(v=>[v.id,v])),parts=[];
    for(const n of draft.nodes){
      if(!(n.kind==='mesh'&&n.meshRole!=='hole'||includeReferences&&n.kind==='referenceMesh')||n.hidden||layers.get(n.layerId)?.hidden||ids&&!ids.includes(n.id))continue;
      let folder=n.folderId,hidden=false;while(folder){const f=folders.get(folder);if(f.hidden)hidden=true;folder=f.parentId;}if(hidden)continue;
      const colored=!hasCurrentPartSurfaceGroups(n)&&n.kind==='mesh'&&meshColorsEnabled(n)&&meshColorParts?.filter(part=>part.rootId===n.id);if(colored?.length){for(const part of colored)parts.push({name:part.name,color:part.color,opacity:part.opacity,mesh:{vertices:part.mesh.verts,triangles:part.mesh.triangles}});continue;}
      const vertices=cadWorldVertices(n.transform,n.mesh.verts);
      const triangles=[...n.mesh.triangles],m=n.transform,det=m[0]*(m[5]*m[10]-m[9]*m[6])-m[4]*(m[1]*m[10]-m[9]*m[2])+m[8]*(m[1]*m[6]-m[5]*m[2]);
      if(det<0)for(let i=0;i<triangles.length;i+=3)[triangles[i+1],triangles[i+2]]=[triangles[i+2],triangles[i+1]];
      parts.push(...splitPartSurfaceMesh(n,{vertices,triangles}));
    }
    return parts;
  }
  function exportModel(project,{format,quality={deflection:.01,angleDegrees:5},ids,meshColorParts,stepAssembly=false}={}){
    // The motion-aware exchange archive is asynchronous because it hashes the
    // completed STEP payload before the ZIP exists. Existing sync formats keep
    // their callable contract; the worker awaits either result.
    if (format === 'fnexchange') return exportExchange(project, { ids });
    if(format==='step')return {data:exportStep(project,{ids,stepAssembly}),extension:'step',mime:'application/step'};
    if(!['stl','obj','3mf','gltf','glb'].includes(format))throw Error('Unbekanntes CAD-Exportformat.');
    if(!Number.isFinite(quality.deflection)||quality.deflection<=0||!Number.isFinite(quality.angleDegrees)||quality.angleDegrees<=0||quality.angleDegrees>180)throw Error('Ungültige CAD-Exportqualität.');
    let parts;
    if(format==='stl'){
      let combined;const shapes=[];
      try{
        const cadNodes=productionNodes(project,{ids});
        parts=meshExportParts(project,{ids});
        if(cadNodes.length<=STL_FUSE_BODY_LIMIT){
          for(const node of cadNodes)shapes.push(worldShape(node));
          if(shapes.length){
            try{
              combined=cadFuseMany(oc,shapes);
              parts.unshift({name:project.name,color:'#bbbbbb',opacity:1,mesh:cadExportMesh(oc,combined,quality)});
            }catch{
              // STL supports multiple solids. If unification exceeds a boolean
              // budget, export the confirmed production bodies separately instead
              // of failing the whole assembly.
              combined?.delete();combined=undefined;
              shapes.splice(0).forEach(shape=>shape.delete());
              parts.unshift(...exportMeshes(project,quality,{ids}));
            }
          }
        }else{
          parts.unshift(...exportMeshes(project,quality,{ids}));
        }
        if(!parts.length)throw Error('Keine sichtbaren CAD-Körper oder Netzteile für den Export.');
      }
      finally{combined?.delete();shapes.forEach(shape=>shape.delete());}
    }else{
      // glTF position attributes are float32. Reserve half of the requested
      // world tolerance for centered-buffer quantization and verify it below.
      const meshQuality=['gltf','glb'].includes(format)?{...quality,deflection:quality.deflection/2}:quality;parts=exportMeshes(project,meshQuality,{ids});
      // Native tessellation indexes vertices per BRep face. 3MF needs shared
      // indices at coincident face seams within each exported CAD part.
      if (format === '3mf') {
        for (const part of parts) {
          const { verts, triangles } = compactCadMesh(part.mesh);
          part.mesh = { vertices: verts, triangles };
        }
      }
      parts.push(...meshExportParts(project,{ids,includeReferences:['3mf','gltf','glb'].includes(format),meshColorParts}));
    }
    return {data:encodeCadMeshes(parts,format,{roundingBudget:quality.deflection/2}),extension:format==='obj'?'zip':format,mime:{stl:'model/stl',obj:'application/zip','3mf':'model/3mf',gltf:'model/gltf+json',glb:'model/gltf-binary'}[format]};
  }
  return {kernel:oc,exportProofs:()=>structuredClone(sourceProofs.entries()),restoreProofs:records=>{if(!Array.isArray(records)||records.length>5000||JSON.stringify(records).length>4*1024*1024)throw Error('Ungültiger interner Geometrienachweis.');for(const [key,proof] of records){if(typeof key!=='string'||typeof proof?.brepDigest!=='string'||!proof.stats)throw Error('Ungültiger interner Geometrienachweis.');sourceProofs.set(key,structuredClone(proof),utf8.encode(key+JSON.stringify(proof)).length);}},nativeNode,stepNode,stepAssembly,stlHousingNode,rebuild,rebuildSubset,display,inspect,worldShape,productionNodes,exportMeshes,exportStep,exportExchange,exportModel,validateReferenceBounds:node=>{alive();referenceBounds(node);return true;},constructionState:()=>({total:[...constructions.values()].reduce((a,b)=>a+b,0),counts:Object.fromEntries(constructions)}),resetConstructionState:()=>constructions.clear(),releaseCaches:()=>{groupFusion.clear();cache.clear();displayCache.clear();inspectionCache.clear();colorRegionCache.clear();exportMeshCache.clear();cadNativeMemory(oc).sample('caches-released');},memorySample:phase=>cadNativeMemory(oc).sample(phase),memoryState:()=>cadNativeMemory(oc).state(),cacheState:()=>cache.state(),sourceProofState:()=>sourceProofs.state(),displayCacheState:()=>displayCache.state(),inspectionCacheState:()=>inspectionCache.state(),colorRegionCacheState:()=>colorRegionCache.state(),exportMeshCacheState:()=>exportMeshCache.state(),dispose:()=>{disposed=true;groupFusion.clear();annotationValidator.dispose();cache.clear();sourceProofs.clear();displayCache.clear();inspectionCache.clear();colorRegionCache.clear();exportMeshCache.clear();}};
}

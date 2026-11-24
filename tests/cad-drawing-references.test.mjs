import test from 'node:test';
import assert from 'node:assert/strict';
import {createCadDrawingSheet,cadDrawingViewFrame,validateCadDrawingProjection,validateCadDrawingSheet,cadDrawingDimension,cadDrawingProblems,updateCadDrawingProjection,remapCadDrawings,selectCadDrawings} from '../src/cad-drawing-data.js';
import {createCadProject,serializeCadProject,parseCadProject,cadProjectStoredVersion,DRAWING_CENTERMARK_PROJECT_VERSION} from '../src/cad-project.js';
const signature='a'.repeat(64),reference=(role='box.edge.x.y.min.z.max')=>({source:{rootId:'body',path:['child']},role}),line=(id,length=40,references=[reference()])=>({id,kind:'line',hidden:false,a:[0,0],b:[length,0],...(references?{sourceReferences:references}:{})});
const projection=(curves=[line('old')],sign=signature)=>({kind:'cad-drawing-projection',view:'top',frame:cadDrawingViewFrame('top'),curves,bounds:{min:[0,0],max:[60,20]},sourceSignatures:[{id:'body',signature:sign}],tolerance:1e-7,approximation:'exact-native-curves'});
function fixture(curves){const sheet=createCadDrawingSheet({id:'sheet',sourceIds:['body']});sheet.views=[{id:'top',kind:'top',sourceIds:['body'],position:[60,60],projection:projection(curves)}];sheet.annotations=[{id:'dimension',kind:'length',viewId:'top',curveIds:['old'],sourceSignatures:[{id:'body',signature}],position:[10,20]}];return sheet;}
test('drawing provenance is bounded to exact named sources and STEP references require the whole original geometry',()=>{
 assert.equal(validateCadDrawingProjection(projection()).curves[0].sourceReferences[0].role,reference().role);for(const mutate of [p=>p.curves[0].sourceReferences[0].faceIndex=1,p=>p.curves[0].sourceReferences[0].source.path=Array(13).fill('x'),p=>p.curves[0].sourceReferences[0].source.rootId='foreign',p=>p.curves[0].sourceReferences=Array.from({length:9},(_,i)=>reference('edge'+i)),p=>p.curves[0].sourceReferences=[reference('step.edge.exact.'+'b'.repeat(64))]]){const bad=projection();mutate(bad);assert.throws(()=>validateCadDrawingProjection(bad));}const step=projection([line('old',40,[{...reference('step.edge.exact.'+'b'.repeat(64)),geometrySignature:signature}])]);assert.doesNotThrow(()=>validateCadDrawingProjection(step));
});
test('explicit drawing updates follow exactly one semantic role set across changed geometry without nearest-edge matching',()=>{
 const first=reference(),second=reference('box.edge.x.y.min.z.min'),sheet=fixture([line('old',40,[first,second])]),next=projection([line('geometrically-closer',40,[reference('box.edge.x.y.max.z.min')]),line('new',60,[second,first])],'b'.repeat(64)),updated=updateCadDrawingProjection(sheet,'top',next);assert.deepEqual(updated.annotations[0].curveIds,['new']);assert.equal(cadDrawingDimension(updated,updated.annotations[0]).value,60);assert.deepEqual(updated.annotations[0].position,[10,20]);assert.equal(updated.annotations[0].sourceSignatures[0].signature,'b'.repeat(64));assert.equal(updated.annotations[0].curveReferences[0].sourceReferences.length,2);assert.deepEqual(cadDrawingProblems(updated),[]);assert.equal(sheet.annotations[0].curveIds[0],'old');
});
test('ambiguous roles and changed STEP bodies remain explicitly unresolved until repicked even if an old curve ID survives',()=>{
 const ambiguous=updateCadDrawingProjection(fixture(),'top',projection([line('old'),line('second')],'b'.repeat(64)));assert.equal(ambiguous.annotations[0].unresolved,true);assert.equal(cadDrawingProblems(ambiguous)[0].code,'LOST_DIMENSION_REFERENCE');const repeated=updateCadDrawingProjection(ambiguous,'top',projection([line('old')],signature));assert.equal(repeated.annotations[0].unresolved,true);const old={...reference('step.edge.exact.'+'c'.repeat(64)),geometrySignature:signature},next={...old,geometrySignature:'d'.repeat(64)},step=updateCadDrawingProjection(fixture([line('old',40,[old])]),'top',projection([line('old',60,[next])],'b'.repeat(64)));assert.equal(step.annotations[0].unresolved,true);assert.throws(()=>cadDrawingDimension(step,step.annotations[0]),/verloren|mehrdeutig/);
});
test('unsupported projection fragments retain the prior lost-reference behavior and semantic radius changes cannot become ellipse measurements',()=>{
 const unsupported=updateCadDrawingProjection(fixture([line('old',40,null)]),'top',projection([line('new',60,null)],'b'.repeat(64)));assert.equal(unsupported.annotations[0].curveReferences,undefined);assert.equal(cadDrawingProblems(unsupported)[0].code,'LOST_DIMENSION_REFERENCE');const sheet=fixture();sheet.annotations[0].kind='radius';sheet.views[0].projection.curves=[{id:'old',kind:'circle',hidden:false,center:[0,0],radius:5,sourceReferences:[reference('cylinder.edge.cap.max')]}];const next=projection([{id:'ellipse',kind:'ellipse',hidden:false,center:[0,0],radii:[5,10],xAxis:[1,0],yAxis:[0,1],startAngle:0,endAngle:Math.PI*2,clockwise:false,closed:true,sourceReferences:[reference('cylinder.edge.cap.max')]}],'b'.repeat(64));assert.equal(updateCadDrawingProjection(sheet,'top',next).annotations[0].unresolved,true);
});
test('library remapping rewrites every stable source address and subset filtering excludes foreign annotation references',()=>{
 const updated=updateCadDrawingProjection(fixture(),'top',projection([line('new',60)],'b'.repeat(64))),document={version:1,sheets:[updated]},mapping=new Map([['body','copy'],['child','child-copy']]);let id=0;const copy=remapCadDrawings(document,mapping,prefix=>prefix+'-'+(++id)),sheet=copy.sheets[0];assert.deepEqual(sheet.views[0].projection.curves[0].sourceReferences[0].source,{rootId:'copy',path:['child-copy']});assert.deepEqual(sheet.annotations[0].curveReferences[0].sourceReferences[0].source,{rootId:'copy',path:['child-copy']});assert.deepEqual(cadDrawingProblems(sheet),[]);assert.equal(selectCadDrawings(document,['body']).sheets.length,1);updated.annotations[0].curveReferences[0].sourceReferences[0].source.rootId='private';assert.equal(selectCadDrawings(document,['body']).sheets.length,0);assert.doesNotThrow(()=>validateCadDrawingSheet(updated));
});
test('centermark annotation attaches associatively to circle, tracks hole movement, becomes unresolved on deletion, and requires format 37',()=>{
 const circleRef=reference('cylinder.edge.bore.1');
 const circleCurve=(id,center=[15,25],r=5,refs=[circleRef])=>({id,kind:'circle',hidden:false,center,radius:r,sourceReferences:refs});
 const sheet=createCadDrawingSheet({id:'sheet',sourceIds:['body']});
 sheet.views=[{id:'top',kind:'top',sourceIds:['body'],position:[60,60],projection:projection([circleCurve('hole-1')])}];
 sheet.annotations=[{id:'cm-1',kind:'centermark',viewId:'top',curveIds:['hole-1'],sourceSignatures:[{id:'body',signature}],curveReferences:[{sourceReferences:[circleRef]}],position:[75,35]}];
 const dim=cadDrawingDimension(sheet,sheet.annotations[0]);
 assert.equal(dim.value,5);
 assert.equal(dim.text,'');
 assert.deepEqual(dim.points,[[15,25]]);
 assert.deepEqual(cadDrawingProblems(sheet),[]);
 const projectWithout=createCadProject({drawings:{version:1,sheets:[createCadDrawingSheet({id:'plain',sourceIds:['body']})]}});
 assert.ok(cadProjectStoredVersion(projectWithout)<37);
 const projectWith=createCadProject({drawings:{version:1,sheets:[sheet]}});
 assert.equal(cadProjectStoredVersion(projectWith),DRAWING_CENTERMARK_PROJECT_VERSION);
 const serialized=serializeCadProject(projectWith);
 const parsed=parseCadProject(serialized);
 assert.equal(parsed.version,DRAWING_CENTERMARK_PROJECT_VERSION);
 assert.equal(parsed.drawings.sheets[0].annotations[0].kind,'centermark');
 assert.deepEqual(parsed.drawings.sheets[0].annotations[0].curveIds,['hole-1']);
 const invalidLow=JSON.parse(serialized);
 invalidLow.version=36;
 assert.throws(()=>parseCadProject(JSON.stringify(invalidLow)),/Mittelpunktmarken in Zeichnungen benötigen Projektformat 37/);
 const movedNext=projection([circleCurve('hole-moved',[30,45],5,[circleRef])],'b'.repeat(64));
 const updated=updateCadDrawingProjection(sheet,'top',movedNext);
 assert.equal(updated.annotations[0].unresolved,undefined);
 assert.deepEqual(updated.annotations[0].curveIds,['hole-moved']);
 const movedDim=cadDrawingDimension(updated,updated.annotations[0]);
 assert.deepEqual(movedDim.points,[[30,45]]);
 assert.deepEqual(updated.annotations[0].position,[90,15]);
 const deletedNext=projection([line('other')],'c'.repeat(64));
 const lost=updateCadDrawingProjection(sheet,'top',deletedNext);
 assert.equal(lost.annotations[0].unresolved,true);
 assert.equal(cadDrawingProblems(lost)[0].code,'LOST_DIMENSION_REFERENCE');
 assert.throws(()=>cadDrawingDimension(lost,lost.annotations[0]),/verloren|mehrdeutig/);
});

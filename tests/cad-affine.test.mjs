import test from 'node:test';
import assert from 'node:assert/strict';
import {Matrix4,Euler} from 'three';
import {cadPoint,cadVertexBounds,cadWorldVertices,inverseCadMatrix,multiplyCadMatrices,cadFrameSources,dissolveCadGroup,resizeCadAtCorner} from '../src/cad-affine.js';
const close=(a,b)=>a.forEach((v,i)=>assert.ok(Math.abs(v-b[i])<1e-9,`${a} != ${b}`));
const source=transform=>({id:'source',kind:'cad',name:'Quelle',source:'native',solid:true,transform,recipe:{type:'box',size:[20,10,8]},brep:{format:'OpenCascade-BRep',data:'Schema-Fixture',triangulation:false},stats:{bounds:{min:[-10,-5,-4],max:[10,5,4]},volume:1600,solids:1}});
function affine(){return new Matrix4().makeTranslation(5,-3,8).multiply(new Matrix4().makeRotationFromEuler(new Euler(.3,.5,-.2))).multiply(new Matrix4().makeScale(-2,.4,1.2)).multiply(new Matrix4().makeRotationZ(.7)).toArray();}

test('bulk mesh placement matches individual points exactly and bounds only actual vertices',()=>{
  const raw=Object.freeze(Array.from({length:3075},(_,i)=>Math.sin(i*.731)*137.83));
  for(const matrix of [affine(),new Matrix4().toArray(),new Matrix4().makeScale(-1e-12,31,.6).toArray()]){
    const expected=[],min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
    for(let i=0;i<raw.length;i+=3){
      const point=cadPoint(matrix,raw.slice(i,i+3));expected.push(...point);
      for(let k=0;k<3;k++){min[k]=Math.min(min[k],point[k]);max[k]=Math.max(max[k],point[k]);}
    }
    const world=new Float64Array(raw.length),prefix=[1,2,3];
    assert.deepEqual(cadVertexBounds(matrix,raw,{world,checkFloat32:true}),{min,max});
    assert.deepEqual([...world],expected);
    assert.deepEqual(cadWorldVertices(matrix,raw,prefix),[1,2,3,...expected]);
    assert.throws(()=>cadVertexBounds(matrix,raw,{tick:i=>{if(i===3072)throw Error('abort')}}),/abort/);
  }
});
test('bulk placement rejects projective and singular matrices, truncated, nonfinite and overflowing data',()=>{
  const matrix=affine();
  for(const bad of [[1,2],[0,NaN,0],[1,'2',3],[1,,3],[1e308,1e308,1e308]]){
    const scale=new Matrix4().makeScale(5,1,1).toArray();
    assert.throws(()=>cadWorldVertices(scale,bad));
    assert.throws(()=>cadVertexBounds(scale,bad));
  }
  assert.throws(()=>cadVertexBounds(matrix,[1e40,0,0],{checkFloat32:true}),/darstellbare/);
  assert.throws(()=>cadWorldVertices(new Matrix4().makeScale(0,1,1).toArray(),[0,0,0]),/Singuläre/);
  matrix[7]=1;
  assert.throws(()=>cadVertexBounds(matrix,[1,2,3]),/affine/);
});

test('Dissolving a mirrored nonuniform rotated CAD group preserves shear and every original CAD source',()=>{
  const frame=affine(),node=source(new Matrix4().makeTranslation(7,2,3).multiply(new Matrix4().makeRotationX(.4)).toArray());
  const group={kind:'cad',source:'group',transform:frame,children:[node],layerId:'test',folderId:null},before=structuredClone(group),released=dissolveCadGroup(group)[0];
  assert.deepEqual(group,before);assert.deepEqual(released.recipe,node.recipe);assert.deepEqual(released.brep,node.brep);assert.equal(released.id,node.id);assert.equal(released.mesh,undefined);
  for(const p of [[0,0,0],[-10,-5,-4],[10,5,4],[3,-2,1]])close(cadPoint(released.transform,p),cadPoint(frame,cadPoint(node.transform,p)));
  const regrouped=cadFrameSources([released],frame)[0];close(regrouped.transform,node.transform);
  assert.throws(()=>cadFrameSources([{kind:'referenceMesh'}],frame),/Netzreferenzen/);
  const disabled=structuredClone(group);disabled.children[0].suppressed=true;const hidden=dissolveCadGroup(disabled)[0];assert.equal(hidden.hidden,true);assert.equal(hidden.suppressed,undefined);
});

test('CAD corner dimensions retain the opposite corner and bottom under affine shear/mirror',()=>{
  const original=source(affine()),anchor=[10,-5,-4],target=[40,25,9],next=resizeCadAtCorner(original,target,{corner:[-1,1,1]});
  close(cadPoint(next.transform,anchor),cadPoint(original.transform,anchor));
  const dimensions=[20,10,8].map((d,i)=>d*Math.hypot(...next.transform.slice(i*4,i*4+3)));close(dimensions,target);
  assert.deepEqual(next.brep,original.brep);assert.deepEqual(next.recipe,original.recipe);
  assert.throws(()=>resizeCadAtCorner(original,[0,1,1]),/CAD-Maße/);
});

test('CAD transforms never accept singular or projective matrices',()=>{
  const singular=new Matrix4().makeScale(1,0,1).toArray(),projective=new Matrix4().toArray();projective[3]=.1;
  assert.throws(()=>multiplyCadMatrices(affine(),singular));assert.throws(()=>multiplyCadMatrices(affine(),projective));
  const tiny=new Matrix4().makeScale(1e-120,1e-120,1e-120).toArray();close(multiplyCadMatrices(tiny,inverseCadMatrix(tiny)),new Matrix4().toArray());
});

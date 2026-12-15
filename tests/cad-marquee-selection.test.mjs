import test from 'node:test';
import assert from 'node:assert/strict';
import {Mesh,TorusGeometry,Matrix4,PerspectiveCamera,BufferGeometry,Float32BufferAttribute} from 'three';
import {createMarqueeMeshTest,marqueeIntersectsMesh as hit} from '../src/cad-marquee-selection.js';
const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
const rect={left:-.1,right:.1,bottom:-.1,top:.1};
test('partial contact, edge crossing and a window inside a face select the display',()=>{
  assert.equal(hit([-.8,-.8,0,.8,-.8,0,0,.8,0],null,identity,rect),true);
  assert.equal(hit([.1,0,0,.8,0,0,.8,.8,0],null,identity,rect),true);
  assert.equal(hit([-.8,0,0,.8,0,0,0,.8,0],null,identity,{...rect,bottom:-.01,top:.01}),true);
});
test('empty silhouette corners, gaps and clipped geometry do not select',()=>{
  assert.equal(hit([-.8,-.8,0,.8,-.8,0,-.8,.8,0],null,identity,{left:.3,right:.5,bottom:.3,top:.5}),false);
  const gap=[-.8,-.8,0,-.2,-.8,0,-.2,.8,0,.2,-.8,0,.8,-.8,0,.2,.8,0];
  assert.equal(hit(gap,null,identity,rect),false);
  assert.equal(hit([-.8,-.8,2,.8,-.8,2,0,.8,2],null,identity,rect),false);
  assert.equal(hit([-.8,-.8,-2,.8,-.8,-2,0,.8,-2],null,identity,rect),false);
});
test('indexed, affine and perspective displays support viewport clipping',()=>{
  const vertices=[-.8,-.8,0,.8,-.8,0,0,.8,0];
  assert.equal(hit(vertices,[0,1,2],identity,rect),true);
  assert.equal(hit(vertices,[0,1,2],identity.map((v,k)=>k===12?2:v),rect),false);
  const perspective=[1,0,0,0,0,1,0,0,0,0,-11/9,-1,0,0,-20/9,0];
  assert.equal(hit([-.5,-.5,-2,.5,-.5,-2,0,.5,-.5],null,perspective,rect),true);
  assert.equal(hit([-.5,-.5,2,.5,-.5,2,0,.5,2],null,perspective,rect),false);
});


test('Block culling agrees with exact triangle clipping for holes, perspective, mirrors and the near plane',()=>{
  const geometry=new TorusGeometry(.65,.18,12,32), testMesh=createMarqueeMeshTest();
  const camera=new PerspectiveCamera(65,1,1,30);
  const transforms=[identity, new Matrix4().makeScale(-1.3,.75,1).setPosition(.2,-.25,0).elements,
    ...[-2,-1,-.05,1].map(z=>camera.projectionMatrix.clone().multiply(
      new Matrix4().makeRotationX(.8).setPosition(0,0,z)).elements)];
  for(const g of [geometry,geometry.toNonIndexed()]){
    const mesh=new Mesh(g);
    for(const matrix of transforms){
      for(let x=-4;x<=4;x++)for(let y=-4;y<=4;y++){
        const r={left:x*.22-.06,right:x*.22+.06,bottom:y*.22-.06,top:y*.22+.06};
        assert.equal(testMesh(mesh,matrix,r),hit(g.attributes.position.array,g.index?.array,matrix,r));
      }
    }
    mesh.material.dispose();g.dispose();
  }
});

test('Marquee recalculates changed transforms and buffers and retains contacts at its tolerance',()=>{
  const g=new BufferGeometry(), mesh=new Mesh(g), testMesh=createMarqueeMeshTest(), m=[...identity];
  const positions=new Float32BufferAttribute([.5,0,0,.7,0,0,.5,.5,0,0,0,0],3);
  g.setAttribute('position',positions);
  g.setIndex(Array.from({length:65},()=>[0,1,2]).flat());
  const check=expected=>assert.equal(testMesh(mesh,m,rect),expected);
  check(false);
  m[12]=-.4+5e-11;check(true);
  m[12]=0;check(false);
  g.index.setX(192,3);g.index.needsUpdate=true;check(true);
  positions.setX(3,.8);positions.needsUpdate=true;check(false);
  g.setAttribute('position',new Float32BufferAttribute([0,0,0,.7,0,0,.5,.5,0,1,0,0],3));
  check(true);
  g.dispose();mesh.material.dispose();
});

import { largeMeshCatalog, largeMeshDigest, reduceLargeMesh } from '../src/mesh-large-reduce.js';
import { BufferGeometry, EdgesGeometry, Float32BufferAttribute } from 'three';
import test from 'node:test';import assert from 'node:assert/strict';
import {reduceCurvedMesh} from '../src/mesh-curved-reduce.js';
import {denseBoxMesh,meshNode,reductionOptions,reductionKernel} from './fixtures/mesh-reduce-fixtures.mjs';
import {meshSelectionGeometryDigest} from '../src/mesh-selection-data.js';import {exactReductionProtectionRemap} from '../src/mesh-reduce.js';import {fromMesh,meshData} from '../src/mesh-engine/geometry.js';
const options=(n,set={})=>reductionOptions(n,{method:'curved-v1',maxDeviation:.02,target:25,...set}),face=(n,id)=>n.mesh.triangles.slice(id*3,id*3+3).map(v=>n.mesh.verts.slice(v*3,v*3+3));
async function sphere(){const k=await reductionKernel(),m=k.Manifold.sphere(10,288);try{return meshNode(meshData(m));}finally{m.delete();}}
function protect(n,ids){n.metadata.meshProtection={format:'FormnaroMeshProtection',version:1,regions:[{id:'cap',name:'Anlage',purpose:'contact',geometryDigest:meshSelectionGeometryDigest(n),triangleIds:ids}]};return n;}
test('Curved optimizer reduces a real dense round surface with retained coordinates and independently checked closed volume',async()=>{const n=await sphere(),before=structuredClone(n),r=await reduceCurvedMesh(n,options(n));assert.deepEqual(n,before);assert.ok(r.report.afterTriangles<r.report.beforeTriangles*.8);assert.ok(r.report.errorEstimateMm<=.0200001);assert.ok(r.report.sampledDeviation.sampledMaximum<=.0200001);assert.equal(r.report.errorIsGlobalDistanceProof,false);assert.equal(r.report.boundaryEdges,0);const a=fromMesh(n.mesh),b=fromMesh(r.mesh);try{assert.equal(b.status(),'NoError');const parts=b.decompose();assert.equal(parts.length,1);parts.forEach(p=>p.delete());assert.ok(Math.abs(a.volume()-b.volume())/a.volume()<=.01);}finally{a.delete();b.delete();}const coords=new Set(Array.from({length:n.mesh.verts.length/3},(_,i)=>n.mesh.verts.slice(i*3,i*3+3).join(',')));for(let i=0;i<r.mesh.verts.length;i+=3)assert.ok(coords.has(r.mesh.verts.slice(i,i+3).join(',')));});
test('Selected curved patch preserves every unselected and protected triangle exactly with safe protection remap',async()=>{const n=await sphere(),count=n.mesh.triangles.length/3,chosen=Array.from({length:count/2},(_,i)=>i),protectedIds=chosen.filter((_,i)=>i<20);protect(n,protectedIds);const r=await reduceCurvedMesh(n,options(n,{scope:'selection',triangleIds:chosen})),after={...n,mesh:r.mesh,metadata:{...n.metadata,meshProtection:r.protection}};assert.ok(r.report.removedTriangles>0);assert.equal(exactReductionProtectionRemap(n,after),true);const faces=new Set(Array.from({length:after.mesh.triangles.length/3},(_,i)=>JSON.stringify(face(after,i))));for(let i=count/2;i<count;i++)assert.ok(faces.has(JSON.stringify(face(n,i))));for(const i of protectedIds)assert.ok(faces.has(JSON.stringify(face(n,i))));});
test('Curved reduction refuses stale, over-limit, fully protected and canceled inputs without touching sources',async()=>{const n=await sphere(),before=JSON.stringify(n);await assert.rejects(reduceCurvedMesh(n,{...options(n),geometryDigest:'a'.repeat(64)}),{code:'MESH_REDUCE_STALE'});const abort=new AbortController();abort.abort();await assert.rejects(reduceCurvedMesh(n,options(n),{signal:abort.signal}),{name:'AbortError'});const huge=structuredClone(n);while(huge.mesh.triangles.length/3<=150000)huge.mesh.triangles.push(...n.mesh.triangles.slice(0,3000));await assert.rejects(reduceCurvedMesh(huge,options(huge)),{code:'MESH_REDUCE_LIMIT'});assert.equal(JSON.stringify(n),before);protect(n,Array.from({length:n.mesh.triangles.length/3},(_,i)=>i));await assert.rejects(reduceCurvedMesh(n,options(n)),{code:'MESH_REDUCE_NO_CHANGE'});});

test('Open curved surface retains its exact original boundary without a closed-material claim',async()=>{const n=await sphere(),v=n.mesh.verts;n.mesh.triangles=n.mesh.triangles.filter((_,i,t)=>{const f=Math.floor(i/3)*3;return [t[f],t[f+1],t[f+2]].every(id=>v[id*3+2]>=0);});const r=await reduceCurvedMesh(n,options(n));assert.ok(r.report.boundaryEdges>0);assert.equal(r.report.volumePercentChange,null);assert.ok(r.report.removedTriangles>0);});
test('Independent 1-percent closed-volume guard rejects an over-aggressive curved candidate',async()=>{const n=await sphere(),before=JSON.stringify(n);await assert.rejects(reduceCurvedMesh(n,options(n,{maxDeviation:1,target:1})),/Volumenänderung/);assert.equal(JSON.stringify(n),before);});
test('World-millimeter budgets respect mirrored translated placements and protected non-Float32 coordinates stay exact',async()=>{const n=await sphere();n.mesh.verts=n.mesh.verts.map((v,i)=>v+(i%3===0?.123456789012345:0));n.transform=[-1,0,0,0,0,1,0,0,0,0,1,0,1000000,17,11,1];protect(n,[0,1,2,3]);const before=JSON.stringify(n),r=await reduceCurvedMesh(n,options(n)),after={...n,mesh:r.mesh,metadata:{...n.metadata,meshProtection:r.protection}};assert.ok(r.report.removedTriangles>0);assert.ok(r.report.sampledDeviation.sampledMaximum<=.0200001);assert.equal(exactReductionProtectionRemap(n,after),true);assert.equal(JSON.stringify(n),before);});

test('A sheared far-from-origin candidate over the measured budget is rejected rather than forcing the target',async()=>{const n=await sphere();n.mesh.verts=n.mesh.verts.map((v,i)=>v+(i%3===0?.123456789012345:0));n.transform=[-1,0,0,0,.2,1,0,0,0,0,1.2,0,1000000,17,11,1];protect(n,[0,1,2,3]);const before=JSON.stringify(n);await assert.rejects(reduceCurvedMesh(n,options(n)),/Oberflächenabstände.*überschreiten/);assert.equal(JSON.stringify(n),before);});

// Alternating offsets create narrow triangles like the seams of a tessellated CAD ring.
function staggeredRing(offset, rows) {
  const columns = 48, verts = [], triangles = [];
  const index = (i, j) => (i % columns) * rows + (j % rows);
  for (let i = 0; i < columns; i++) {
    for (let j = 0; j < rows; j++) {
      const u = ((i + offset * (j % 2)) * Math.PI * 2) / columns, v = (j * Math.PI * 2) / rows;
      const radius = 3 + Math.cos(v);
      verts.push(radius * Math.cos(u), radius * Math.sin(u), Math.sin(v));
      const a = index(i, j), b = index(i + 1, j), c = index(i + 1, j + 1), d = index(i, j + 1);
      triangles.push(a, b, c, a, c, d);
    }
  }
  return meshNode({ verts, triangles });
}

function visibleCreases(mesh) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(mesh.verts, 3));
  geometry.setIndex(mesh.triangles);
  const edges = new EdgesGeometry(geometry, 35);
  const count = edges.attributes.position.count / 2;
  edges.dispose();
  geometry.dispose();
  return count;
}

test('50% curved reduction retries a smooth ring without introducing sharp edges', async () => {
  const n = staggeredRing(0.25, 96), before = structuredClone(n);
  assert.equal(visibleCreases(n.mesh), 0);
  const r = await reduceCurvedMesh(n, options(n, { target: 50 }));
  assert.equal(visibleCreases(r.mesh), 0);
  assert.equal(r.report.afterTriangles, 4608);
  assert.ok(r.report.additionalPinnedVertices > 0);
  assert.ok(r.report.adaptiveAttempts > 1);
  assert.ok(r.report.patchCheck.points > 0);
  assert.ok(r.report.patchCheck.maximum <= 0.02);
  assert.deepEqual(n, before);
});

test('Curved reduction retains more triangles if the ring needs them', async () => {
  const n = staggeredRing(0.45, 64);
  const r = await reduceCurvedMesh(n, options(n, { target: 50 }));
  assert.equal(visibleCreases(r.mesh), 0);
  assert.ok(r.report.removedTriangles > 0);
  assert.ok(r.report.afterTriangles > r.report.beforeTriangles / 2);
  assert.equal(r.report.limitedBySafety, true);
  assert.equal(r.report.targetReached, false);
  assert.ok(r.report.patchCheck.maximum <= 0.02);
});

test('Large reduction checks the resulting creases and preserves the exact source', async () => {
  const n = staggeredRing(0.25, 96), before = structuredClone(n);
  const options = { method: 'large-v1', geometryDigest: largeMeshCatalog(n).geometryDigest,
    target: 4608, quality: 30, preserveFeatures: true };
  const r = await reduceLargeMesh(n, options);
  assert.equal(visibleCreases(r.mesh), 0);
  assert.ok(r.report.creaseRetries > 0);
  assert.ok(r.report.afterTriangles < r.report.beforeTriangles);
  assert.equal(r.report.before.euler, r.report.after.euler);
  assert.deepEqual(n, before);
});

test('Local crease protection reaches half density and can replay a previous large-v1 mesh', async () => {
  const n = staggeredRing(0.45, 48);
  const opts = { method: 'large-v1', geometryDigest: largeMeshCatalog(n).geometryDigest,
    target: 2304, quality: 30, preserveFeatures: true };
  const r = await reduceLargeMesh(n, opts);
  assert.equal(visibleCreases(r.mesh), 0);
  assert.equal(r.report.afterTriangles, opts.target);
  assert.equal(r.report.targetReached, true);
  assert.equal(r.report.fallbackTarget, null);
  // Digest from the original large-v1 retry schedule for this ring.
  const digest = '61670250c956ef0329cd22843a8838b5ace902f8875db4f0e0061da8d38945bd';
  const restored = await reduceLargeMesh(n, opts, { verifyStoredDigest: digest });
  assert.equal(restored.report.afterTriangles, 3286);
  assert.equal(largeMeshDigest(restored.mesh), digest);
});

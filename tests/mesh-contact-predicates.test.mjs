import test from 'node:test';
import assert from 'node:assert/strict';
import {projectedOrientation,sharedSimplexSeparates} from '../src/mesh-contact-predicates.js';
test('Exact orientation resolves cancellation, translation, subnormals and collinearity',()=>{assert.equal(projectedOrientation([0,0],[1,0],[0,1],0,1),1);assert.equal(projectedOrientation([0,0],[1,1],[2,2],0,1),0);assert.equal(projectedOrientation([0,0],[Number.MIN_VALUE,0],[0,Number.MIN_VALUE],0,1),1);assert.equal(projectedOrientation([1e8,1e8],[1e8+1,1e8+1],[1e8+2,1e8+2+1e-7],0,1),1);});
test('Affine neighboring fan separates exactly while positive overlaps do not',()=>{const a=[[48.5,5,13],[45.666666054725646,6.666666746139526,13],[49.00000002384186,6.666666746139526,13]],b=[[45.666666054725646,6.666666746139526,13],[42.33333303928375,6.666666746139526,13],[42.833333027362826,8.333333373069763,13]];assert.equal(sharedSimplexSeparates(a,b,[a[1]]),true);const p=[0,0,0],q=[1,0,0],u=[.5,.00005,0],v=[.5,.000025,0];assert.equal(sharedSimplexSeparates([p,q,u],[q,p,v],[p,q]),false);assert.equal(sharedSimplexSeparates([p,q,u],[q,p,[.5,-.000025,0]],[p,q]),true);assert.equal(sharedSimplexSeparates([p,[2,0,0],[0,2,0]],[p,[1,0,0],[1,1,0]],[p]),false);});

test('A planar thread flank touching an inclined face only at one corner is not an intersection', () => {
  const p = [3.469459295272827, -0.08063444495201111, 0.5050000548362732];
  const a = [[3.4566922187805176,-0.34070655703544617,0.5172414779663086],
    [3.4734175205230713,0,0.5172414779663086], p];
  const b = [[3.4566922187805176,-0.34070655703544617,p[2]],p,[3.65997314453125,1.9577449560165405,p[2]]];
  assert.equal(sharedSimplexSeparates(a,b,[p]),true);
  assert.equal(sharedSimplexSeparates(b,a,[p]),true);
  assert.equal(sharedSimplexSeparates([p,[1,0,1],[1,0,0]],[p,[1,0,1],[2,0,1]],[p]),false);
});

import {auditMeshIntersections} from '../src/mesh-smooth.js';

test('An inclined face meeting a narrow face only at a corner stays valid under STL translations',()=>{
  const ids=[[1,0,2],[3,0,4]];
  const offsets=[[0,0,0],[-2556,2552,0],[-15364,15406,0],[-18742,18806,0],[-8050,8050,36852]];
  for(const p of [[0,0,0],[-10.56515884399414,-14.044609069824219,2.8339996337890625],[120,-160,25]]){
    const points=offsets.map(v=>v.map((x,i)=>p[i]+x/131072));
    const [a,b]=ids.map(face=>face.map(k=>points[k]));
    assert.equal(sharedSimplexSeparates(a,b,[points[0]]),true);
    assert.deepEqual(auditMeshIntersections(ids,points,{collect:true}).pairs,[]);
    const crossing=[p,[2,0,0],[0,2,0],[.5,.5,-1],[.5,.5,1]].map((v,i)=>i===0?v:v.map((x,j)=>p[j]+x));
    assert.deepEqual(auditMeshIntersections(ids,crossing,{collect:true}).pairs,[[0,1]]);
  }
});

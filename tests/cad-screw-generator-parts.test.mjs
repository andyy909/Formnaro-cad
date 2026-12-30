import {cadDisplayMesh,cadExportMesh} from '../src/cad-native-kernel.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildCadThread,cadThreadDefinition} from '../src/cad-screw-surfaces.js';
import {buildCadRecipe,cadRecipeVolume,cadRecipeBounds} from '../src/cad-recipes.js';
import {oc,near,check,meridianVertices,expectedThreadVolume,checkThreadSection} from './fixtures/cad-screw-checks.mjs';
test('CAD heads, axial bores, exterior introduction chamfers, nuts and interior clearance remain native and dimensioned',()=>{
  for(const head of ['hex','round']){
    const p={length:1.25,leadIn:0,head,headHeight:1.5,bore:2},d=cadThreadDefinition(p),shape=buildCadThread(oc,p),headArea=head==='hex'?3*Math.sqrt(3)/2*(d.p.headDiameter/2)**2:Math.PI*(d.p.headDiameter/2)**2;
    try{check(shape);near(cadRecipeBounds(oc,shape).size[2],2.75,2e-6);near(cadRecipeVolume(oc,shape),expectedThreadVolume(d)+headArea*1.5-Math.PI*(1.25+1.5),.004);}finally{shape.delete();}
  }
  const unchamfered=buildCadThread(oc,{length:1.25,leadIn:0}),chamfered=buildCadThread(oc,{length:1.25,leadIn:.3});
  try{check(chamfered);assert.ok(cadRecipeVolume(oc,chamfered)<cadRecipeVolume(oc,unchamfered));const points=meridianVertices(chamfered);for(const z of [-.625,.625])for(const sign of [-1,1])assert.ok(points.filter(p=>Math.abs(p[2]-z)<1e-5&&Math.sign(p[1])===sign).every(p=>Math.abs(p[1])<=3.7001));}finally{unchamfered.delete();chamfered.delete();}
  for(const outerShape of ['hex','round']){
    const p={kind:'nut',outerShape,length:1.25,leadIn:0,clearance:.15},d=cadThreadDefinition(p),nut=buildCadThread(oc,p),hole=buildCadThread(oc,{...p,kind:'cutter'}),area=outerShape==='hex'?3*Math.sqrt(3)/2*7.5**2:Math.PI*7.5**2;
    try{check(nut);check(hole);near(cadRecipeVolume(oc,nut)+cadRecipeVolume(oc,hole),area*1.25,1e-5);checkThreadSection(hole,d);near(d.major,4.15);near(cadRecipeBounds(oc,nut).size[2],1.25,2e-6);}finally{nut.delete();hole.delete();}
  }
  const nut=buildCadRecipe(oc,{type:'nut',size:[15,15,1.25],params:{length:1.25,leadIn:.3}});try{check(nut);}finally{nut.delete();}
});

test('Tr12x3 nut retains both chamfered entries at display and export quality', () => {
  const shape = buildCadThread(oc, {
    kind: 'nut', profile: 'trapezoid', diameter: 12, length: 24, pitch: 3, depth: 1.3,
    outerShape: 'round', outerDiameter: 20, clearance: 0.15, leadIn: 0.5,
  });
  try {
    check(shape);
    const volume = cadRecipeVolume(oc, shape);
    near(volume, 5337.855, 0.1);
    for (const [deflection, angleDegrees] of [[0.01, 5], [0.04, 12]]) {
      const quality = { deflection, angleDegrees };
      for (const mesh of [cadDisplayMesh(oc, shape, quality), cadExportMesh(oc, shape, quality)]) {
        const { vertices, triangles } = mesh;
        const edges = new Map(), ids = new Map(), indices = [];
        // Faces have their own vertex buffers. Match shared boundaries at float precision.
        for (let i = 0; i < vertices.length; i += 3) {
          const key = vertices.slice(i, i + 3).map(v => Math.round(v * 1e5)).join(',');
          if (!ids.has(key)) ids.set(key, ids.size);
          indices.push(ids.get(key));
        }
        for (let i = 0; i < triangles.length; i += 3) {
          for (let j = 0; j < 3; j++) {
            const a = indices[triangles[i + j]], b = indices[triangles[i + (j + 1) % 3]];
            assert.notEqual(a, b);
            const key = a < b ? a + ':' + b : b + ':' + a;
            edges.set(key, (edges.get(key) ?? 0) + 1);
          }
        }
        assert.ok(edges.size > 0 && [...edges.values()].every(count => count === 2), 'Open or nonmanifold nut');
      }
    }
  } finally {
    shape.delete();
  }
});

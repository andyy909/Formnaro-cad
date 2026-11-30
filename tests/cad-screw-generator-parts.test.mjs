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

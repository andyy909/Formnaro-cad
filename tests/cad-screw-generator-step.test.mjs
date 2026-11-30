import test from 'node:test';
import assert from 'node:assert/strict';
import {buildCadThread} from '../src/cad-screw-surfaces.js';
import {buildCadGear,cadRecipeVolume,cadRecipeBounds} from '../src/cad-recipes.js';
import {readCadBrep} from '../src/cad-native-kernel.js';
import {exportCadStep,importCadStep} from '../src/cad-step-io.js';
import {oc,near,check} from './fixtures/cad-screw-checks.mjs';
test('Complete thread, nut and helical gear STEP bodies retain native surfaces, dimensions and volumes on native reload',()=>{
  for(const [name,construct] of [
    ['CAD-Gewinde',()=>buildCadThread(oc,{length:1.25,leadIn:.2,hand:'left',starts:2,head:'hex',headHeight:1,bore:2})],
    ['CAD-Mutter',()=>buildCadThread(oc,{kind:'nut',length:1.25,leadIn:.2,clearance:.15})],
    ['CAD-Schrägzahnrad',()=>buildCadGear(oc,{teeth:8,helixAngle:25,thickness:2,hubDiameter:5,hubHeight:1,bore:2,keyWidth:1,keyDepth:.5})],
  ]){
    const shape=construct();try{
      const bytes=exportCadStep(oc,[{shape,name,color:'#33aa66'}]),text=new TextDecoder().decode(bytes);assert.match(text,/B_SPLINE_SURFACE_WITH_KNOTS/);assert.doesNotMatch(text,/TRIANGULATED_FACE_SET|FACETED_BREP/);
      const imported=importCadStep(oc,bytes),loaded=readCadBrep(oc,imported.brep.data);try{check(loaded);near(cadRecipeVolume(oc,loaded),cadRecipeVolume(oc,shape),1e-5);const a=cadRecipeBounds(oc,shape),b=cadRecipeBounds(oc,loaded);for(let k=0;k<3;k++)near(a.size[k],b.size[k],1e-5);}finally{loaded.delete();}
    }finally{shape.delete();}
  }
});

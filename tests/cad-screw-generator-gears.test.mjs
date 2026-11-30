import test from 'node:test';
import assert from 'node:assert/strict';
import {buildCadRecipe,buildCadGear,gearContour,cadRecipeVolume,cadRecipeBounds} from '../src/cad-recipes.js';
import {cadContourSignedArea} from '../src/cad-original-contours.js';
import {oc,TAU,near,check,meridianVertices} from './fixtures/cad-screw-checks.mjs';
test('Both helical gear hands preserve the normal-module profile, volume, end rotations, bore, hub and key',()=>{
  for(const helixAngle of [-25,25]){
    const params={teeth:8,helixAngle,module:1.5,thickness:3,bore:0,backlash:.1},outline=gearContour(params,{constructionBudget:5e-5}),shape=buildCadGear(oc,params),area=outline.segments.reduce((sum,segment)=>sum+(segment.kind==='arc'?.5*Math.hypot(...segment.start)**2*((Math.atan2(segment.end[1],segment.end[0])-Math.atan2(segment.start[1],segment.start[0])+TAU)%TAU):cadContourSignedArea([segment])),0),rp=outline.dimensions.pitch/2,twist=params.thickness*Math.tan(helixAngle*Math.PI/180)/rp;
    try{check(shape);near(cadRecipeVolume(oc,shape),area*3,.03);near(cadRecipeBounds(oc,shape).size[2],3,1e-6);
      const sectionPoints=meridianVertices(shape);assert.ok(sectionPoints.length>=4);
      // Native planar sections at each end provide the actual end contours.
      for(const [z,angle] of [[-1.5,0],[1.5,twist]]){
        const origin=new oc.gp_Pnt(0,0,z),normal=new oc.gp_Dir(0,0,1),plane=new oc.gp_Pln(origin,normal),cut=new oc.BRepAlgoAPI_Section(shape,plane,true),end=cut.Shape(),ex=new oc.TopExp_Explorer(end,oc.TopAbs_ShapeEnum.TopAbs_VERTEX),actual=[];
        try{while(ex.More()){const raw=ex.Current(),vertex=oc.TopoDS.Vertex(raw),point=oc.BRep_Tool.Pnt(vertex);try{actual.push([point.X(),point.Y(),point.Z()]);}finally{point.delete();vertex.delete();raw.delete();}ex.Next();}for(const segment of outline.segments){const source=segment.start||segment.points[0],target=[source[0]*Math.cos(angle)-source[1]*Math.sin(angle),source[0]*Math.sin(angle)+source[1]*Math.cos(angle),z];assert.ok(actual.some(p=>Math.hypot(...p.map((v,k)=>v-target[k]))<1e-5),`Missing rotated original endpoint ${target}`);}}finally{ex.delete();end.delete();cut.delete();plane.delete();normal.delete();origin.delete();}
      }
    }finally{shape.delete();}
  }
  const gear=buildCadRecipe(oc,{type:'gear',size:[30,30,5],params:{helixAngle:-20,hubDiameter:10,hubHeight:2,keyWidth:2,keyDepth:.5}});try{check(gear);near(cadRecipeBounds(oc,gear).size[2],8,1e-6);}finally{gear.delete();}
});

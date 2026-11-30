import assert from 'node:assert/strict';
import {loadCadKernel} from '../../src/cad-kernel-loader.js';
import {validateCadSolid,writeCadBrep,brepHasNoTriangulation} from '../../src/cad-native-kernel.js';
// The screw generator tests are split over several files: each native block is
// slow enough that together they can pass the 120 s file limit.
export const oc=await loadCadKernel({print:()=>{},printErr:()=>{}}),TAU=2*Math.PI;
export const near=(a,b,e=1e-6)=>assert.ok(Math.abs(a-b)<=e,`${a} vs ${b} (allowance ${e})`);
export function check(shape){assert.equal(validateCadSolid(oc,shape).solids,1);assert.ok(brepHasNoTriangulation(writeCadBrep(oc,shape)));}
export function meridianVertices(shape){
  const point=new oc.gp_Pnt(0,0,0),normal=new oc.gp_Dir(1,0,0),plane=new oc.gp_Pln(point,normal),section=new oc.BRepAlgoAPI_Section(shape,plane,true),cross=section.Shape(),explorer=new oc.TopExp_Explorer(cross,oc.TopAbs_ShapeEnum.TopAbs_VERTEX),result=[];
  try{assert.equal(section.HasErrors(),false);while(explorer.More()){const raw=explorer.Current(),vertex=oc.TopoDS.Vertex(raw),p=oc.BRep_Tool.Pnt(vertex);try{const xyz=[p.X(),p.Y(),p.Z()];if(!result.some(q=>Math.hypot(...q.map((v,k)=>v-xyz[k]))<1e-6))result.push(xyz);}finally{p.delete();vertex.delete();raw.delete();}explorer.Next();}return result;}finally{explorer.delete();cross.delete();section.delete();plane.delete();normal.delete();point.delete();}
}
export function expectedThreadVolume(d){return Math.PI*d.p.length/d.p.pitch*(2*d.crest*d.major**2+2*d.flank*(d.minor**2+d.minor*d.major+d.major**2)/3+2*d.gap*d.minor**2);}
export function checkThreadSection(shape,d){
  const vertices=meridianVertices(shape),lead=(d.p.hand==='right'?1:-1)*d.d.lead;
  for(const [theta,sign] of [[Math.PI/2,1],[3*Math.PI/2,-1]])for(let n=-12;n<=12;n++)for(const [radius,width] of [[d.major,d.crest],[d.minor,d.crest+d.flank]])for(const side of [-1,1]){
    const z=d.phaseOffset+n*d.p.pitch+lead*theta/TAU+side*width;if(z<=-d.p.length/2+1e-3||z>=d.p.length/2-1e-3)continue;
    const target=[0,sign*radius,z];assert.ok(vertices.some(p=>Math.hypot(...p.map((v,k)=>v-target[k]))<=2e-4),`Missing analytic flank/crest endpoint ${target}`);
  }
}

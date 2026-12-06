import test from 'node:test';
import assert from 'node:assert/strict';
import {buildCadThread,cadThreadDefinition,buildCadTwistedSurface,twistedSurfaceDefinition} from '../src/cad-screw-surfaces.js';
import {buildCadGear,cadRecipeVolume,cadRecipeBounds} from '../src/cad-recipes.js';
import {oc,near,check,expectedThreadVolume,checkThreadSection} from './fixtures/cad-screw-checks.mjs';
test('Native thread parameter matrix preserves exact meridian profile, phase, pitch, direction and multiple starts',()=>{
  for(const params of [
    {profile:'metric',hand:'right',starts:1},
    {profile:'metric',hand:'left',starts:2},
    {profile:'trapezoid',hand:'right',starts:3},
    {profile:'custom',hand:'left',starts:4,flankAngle:40,depth:.4,crest:.2},
  ]){
    const p={...params,length:1.25,phase:37,leadIn:0,clearance:.08},d=cadThreadDefinition(p),shape=buildCadThread(oc,p);
    try{check(shape);near(cadRecipeBounds(oc,shape).size[2],p.length,2e-6);near(cadRecipeVolume(oc,shape),expectedThreadVolume(d),Math.PI*p.length*(2*d.major*d.tolerance+d.tolerance**2));checkThreadSection(shape,d);}finally{shape.delete();}
  }
});
test('Native rational circle and original Bezier tensor rotation surfaces retain full analytic error and exact height',()=>{
  const segment={kind:'arc',start:[5,0],through:[5*Math.cos(.4),5*Math.sin(.4)],end:[5*Math.cos(.8),5*Math.sin(.8)]};
  for(const twist of [-.5,.5]){
    const options={height:4,twist,constructionBudget:5e-5},d=twistedSurfaceDefinition(segment,options),surface=buildCadTwistedSurface(oc,segment,options);
    try{assert.equal(surface.UDegree(),2);near(surface.Weight(2,1),Math.cos(.4),1e-12);for(const u of [0,.25,.5,.75,1])for(let i=0;i<=40;i++){
      const v=i/40,b=[(1-u)**2,2*u*(1-u),u*u],den=b.reduce((sum,x,j)=>sum+x*d.profile.weights[j],0),profile=[0,1].map(k=>b.reduce((sum,x,j)=>sum+x*d.profile.weights[j]*d.profile.points[j][k],0)/den),expected=[profile[0]*Math.cos(twist*v)-profile[1]*Math.sin(twist*v),profile[0]*Math.sin(twist*v)+profile[1]*Math.cos(twist*v),4*(v-.5)],point=surface.Value(u,v);
      try{near(point.Z(),expected[2],1e-12);assert.ok(Math.hypot(point.X()-expected[0],point.Y()-expected[1])<=d.interpolationBound*(1+1e-7));}finally{point.delete();}
    }}finally{surface.delete();}
  }
});
test('Unrepresentable or invalid screw-generator parameters fail closed before native construction',()=>{
  assert.throws(()=>cadThreadDefinition({depth:10}),/überlappende|tiefe/);
  assert.throws(()=>cadThreadDefinition({bore:7}),/Gewindekern/);
  assert.throws(()=>cadThreadDefinition({head:'hex',headDiameter:6}),/Schraubenkopf/);
  assert.throws(()=>cadThreadDefinition({leadIn:8}),/Einführfase/);
  assert.throws(()=>cadThreadDefinition({kind:'nut',outerDiameter:8}),/Material/);
  assert.throws(()=>cadThreadDefinition({}, {constructionBudget:1e-9}),/zu klein/);
  assert.throws(()=>buildCadGear(oc,{helixAngle:45,thickness:200}),/volle Windung/);
});

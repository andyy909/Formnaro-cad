import test from 'node:test';
import assert from 'node:assert/strict';
import {loadCadKernel} from '../src/cad-kernel-loader.js';
import {buildCadRecipe} from '../src/cad-recipes.js';
import {cadVolume,cadAffineVolume,transformCad,validateCadSolid,cadBounds,readCadBrep} from '../src/cad-native-kernel.js';
import {cadRecipeForShape} from '../src/cad-form-controls.js';
import {createCadService} from '../src/cad-service.js';
import {createCadProject,parseCadProject,serializeCadProject} from '../src/cad-project.js';
import {cadIdentity} from '../src/cad-affine.js';
const oc=await loadCadKernel({print:()=>{},printErr:()=>{}}),near=(a,b,e=1e-6)=>assert.ok(Math.abs(a-b)<=e,`${a} vs ${b}`);
test('A native sheared/mirrored gear retains affine volume proof across repeated native validity/bounds checks',()=>{
  const source=buildCadRecipe(oc,cadRecipeForShape('gear',{params:{teeth:8,module:1,thickness:2,bore:0}})),matrix=[-1.3,0,0,0,.3,.8,0,0,.1,.2,1.1,0,5,-2,4,1];let world,second;
  try{const volume=cadVolume(oc,source);world=transformCad(oc,source,matrix);near(validateCadSolid(oc,world).volume,cadAffineVolume(volume,matrix));near(cadVolume(oc,world),volume*1.3*.8*1.1);const another=[1,0,0,0,.1,2,0,0,0,0,.5,0,0,0,0,1];second=transformCad(oc,world,another);near(validateCadSolid(oc,second).volume,cadAffineVolume(cadVolume(oc,world),another));assert.equal(validateCadSolid(oc,world).solids,1);assert.ok(cadBounds(oc,world).size.every(size=>size>0));}
  finally{second?.delete();world?.delete();source.delete();}
});
test('Mutating a native affine result invalidates its volume proof and rechecks signed native mass',()=>{
  const source=buildCadRecipe(oc,{type:'box',size:[10,8,6]}),world=transformCad(oc,source,[2,0,0,0,.5,1,0,0,0,0,1,0,0,0,0,1]);
  try{near(cadVolume(oc,world),960);world.Reverse();near(cadVolume(oc,world),-960);assert.throws(()=>validateCadSolid(oc,world),/positivem Volumen/);}
  finally{world.delete();source.delete();}
});
test('A real native boolean cut of a sheared gear proves volume by intersection and survives BRep read/source reconstruction',async()=>{
  let service=createCadService({oc});try{
    const transform=[-1.3,0,0,0,.3,.8,0,0,.1,.2,1.1,0,0,0,0,1],gear=service.nativeNode(cadRecipeForShape('gear',{params:{teeth:8,module:1,thickness:2,bore:0}}),{id:'isolated-volume-group-gear',transform}),hole=service.nativeNode({type:'box',size:[1,1,10]},{id:'isolated-volume-group-hole',solid:false}),group={id:'isolated-volume-group',kind:'cad',name:'Affine gear with hole',source:'group',operation:'union',solid:true,transform:cadIdentity(),children:[gear,hole],brep:gear.brep,stats:gear.stats},project=await service.rebuild(createCadProject({nodes:[group]}));
    near(project.nodes[0].stats.volume,cadAffineVolume(gear.stats.volume,transform)-2.2,2e-6);const read=readCadBrep(oc,project.nodes[0].brep.data);try{near(validateCadSolid(oc,read).volume,project.nodes[0].stats.volume);}finally{read.delete();}
    const serialized=serializeCadProject(project);service.dispose();service=createCadService({oc});const rebuilt=await service.rebuild(parseCadProject(serialized));near(rebuilt.nodes[0].stats.volume,project.nodes[0].stats.volume);assert.deepEqual(rebuilt.nodes[0].children.map(node=>node.transform),project.nodes[0].children.map(node=>node.transform));assert.equal(rebuilt.nodes[0].children[1].solid,false);
  }finally{service.dispose();}
});


test('Cold rigid inspection measures imported BRep bytes and exact rotated bounds', () => {
  const service = createCadService({ oc });
  let local, placed;
  try {
    const source = service.nativeNode({ type: 'cylinder', size: [8, 8, 12] });
    const node = { ...source, source: 'step', stats: { ...source.stats, volume: 1 } };
    delete node.recipe;
    const c = Math.cos(0.64), s = Math.sin(0.64);
    const pose = [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 3, -8, 7, 1];
    const measured = service.inspect(node, pose);
    local = readCadBrep(oc, node.brep.data);
    placed = transformCad(oc, local, pose);
    const bounds = cadBounds(oc, placed);
    for (const key of ['min', 'max', 'size', 'center'])
      bounds[key].forEach((value, i) => near(measured.worldBounds[key][i], value));
    near(measured.volume, Math.PI * 16 * 12);
    assert.equal(measured.solids, 1);
    assert.throws(() => service.inspect({ ...node, brep: { ...node.brep, data: 'invalid' } }, pose));
  } finally {
    placed?.delete();
    local?.delete();
    service.dispose();
  }
});

// Analytic reference, independent of the CAD integrator. Replace the two
// planar Z faces by clamped splines. Greville abscissae preserve x. One
// raised pole adds 3 * (width/9) * (20/3) mm^3; all four edges stay straight.
function splineBox(width = 0.0009) {
  const maker = new oc.BRepPrimAPI_MakeBox(width, 20, 10),
    box = maker.Shape();
  const raw = oc.BRepToolsWrapper.Write(box);
  box.delete();
  maker.delete();
  const knots = [0, 0, 0, ...Array.from({ length: 10 }, (_, i) => (width * i) / 9), width, width, width];
  function patch(z) {
    const rows = ['9 0 0 0 0 3 2 12 3 10 2'];
    for (let i = 0; i < 12; i++) {
      const x = (knots[i + 1] + knots[i + 2] + knots[i + 3]) / 3;
      rows.push([x, 0, z, x, 10, z + (z && i === 5 ? 3 : 0), x, 20, z].join(' '));
    }
    for (let i = 0; i <= 9; i++) rows.push((width * i) / 9 + ' ' + (i === 0 || i === 9 ? 4 : 1));
    rows.push('0 3', '20 3');
    return rows.join('\n');
  }
  const brep = raw
    .replace(/^1 0 0 10 0 0 1 1 0 -?0 -?0 1 0 .*$/m, patch(10))
    .replace(/^1 0 0 0 0 0 1 1 0 -?0 -?0 1 0 .*$/m, patch(0));
  assert.equal(brep.match(/^9 0 0 0 0 3 2 /gm)?.length, 2);
  return oc.BRepToolsWrapper.Read(brep);
}
test('Trimmed spline volume handles opposite orientations and preserves the exact BRep', () => {
  const solid = splineBox(),
    before = oc.FormnaroCadBridge.WriteNoTriangles(solid);
  const native = oc.BRepGProp.VolumePropertiesGK,
    calls = [];
  try {
    oc.BRepGProp.VolumePropertiesGK = new Proxy(native, {
      apply(target, receiver, args) {
        calls.push(args[0].ShapeType());
        return Reflect.apply(target, receiver, args);
      },
    });
    const stats = validateCadSolid(oc, solid);
    near(stats.volume, 0.182, 1e-11);
    assert.deepEqual(calls, Array(4).fill(oc.TopAbs_ShapeEnum.TopAbs_FACE));
    assert.equal(oc.FormnaroCadBridge.WriteNoTriangles(solid), before);
    solid.Reverse();
    assert.throws(() => validateCadSolid(oc, solid), /positivem Volumen/);
    assert.equal(calls.at(-1), oc.TopAbs_ShapeEnum.TopAbs_SOLID);
  } finally {
    oc.BRepGProp.VolumePropertiesGK = native;
    solid.delete();
  }
});
test('Non-converging spline flux and unsupported spans revert to native whole-solid GK', () => {
  const native = oc.BRepGProp.VolumePropertiesGK,
    normal = oc.BRepGProp_Face.prototype.Normal;
  const calls = [];
  let samples = 0;
  try {
    oc.BRepGProp.VolumePropertiesGK = new Proxy(native, {
      apply(target, receiver, args) {
        calls.push([args[0].ShapeType(), args[3], args[4], args[5]]);
        return Reflect.apply(target, receiver, args);
      },
    });
    oc.BRepGProp_Face.prototype.Normal = new Proxy(normal, {
      apply(target, receiver, args) {
        Reflect.apply(target, receiver, args);
        if (++samples % 7 === 0) args[3].SetZ(300);
      },
    });
    for (const width of [0.00045, 0.009]) {
      const solid = splineBox(width);
      try {
        near(validateCadSolid(oc, solid).volume, width * (200 + 20 / 9), 1e-10);
      } finally {
        solid.delete();
      }
    }
    assert.ok(samples > 0);
    assert.deepEqual(calls, Array(2).fill([oc.TopAbs_ShapeEnum.TopAbs_SOLID, 1e-10, true, true]));
  } finally {
    oc.BRepGProp.VolumePropertiesGK = native;
    oc.BRepGProp_Face.prototype.Normal = normal;
  }
});

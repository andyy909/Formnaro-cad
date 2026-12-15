import test from 'node:test';
import assert from 'node:assert/strict';
import {arrangeCadDrawing,cadDrawingProjectionCenter,cadDrawingUpdatedPosition,cadDrawingRescaledPosition,cadDrawingNewViewPosition} from '../src/cad-drawing-layout.js';
const projection=(min,max)=>({bounds:{min,max}}),paperCenter=(position,projection,scale)=>{const center=cadDrawingProjectionCenter(projection);return [position[0]+center[0]*scale,position[1]-center[1]*scale];};

test('first native view centres a far translated entire assembly on its chosen paper anchor',()=>{
 const curves=projection([1980,-3020],[2060,-2970]),before=structuredClone(curves),anchor=[65,100],position=cadDrawingUpdatedPosition(anchor,undefined,curves,1);
 assert.deepEqual(paperCenter(position,curves,1),anchor);assert.deepEqual(curves,before);
 // The complete eighty millimetre span is retained; component locations do not
 // get individually centred or normalised.
 assert.equal(position[0]+curves.bounds.max[0]-(position[0]+curves.bounds.min[0]),80);
});
test('source movement, resizing and changed sections preserve a manually placed view centre',()=>{
 const old=projection([2000,10],[2060,16]),next=projection([-1500,-90],[-1420,-50]),position=[-1880,110],center=paperCenter(position,old,.5),updated=cadDrawingUpdatedPosition(position,old,next,.5);
 assert.deepEqual(paperCenter(updated,next,.5),center);assert.deepEqual(position,[-1880,110]);
});
test('paper scale changes preserve centre and physical model size at every world offset',()=>{
 const p=projection([2000,-1000],[2060,-960]),position=cadDrawingUpdatedPosition([165,145],undefined,p,1),half=cadDrawingRescaledPosition(position,p,1,.5);
 assert.deepEqual(paperCenter(half,p,.5),[165,145]);assert.equal((p.bounds.max[0]-p.bounds.min[0])*.5,30);
 assert.deepEqual(cadDrawingRescaledPosition(half,p,.5,1),position);
});
test('missing initial cache has a paper anchor and invalid layout values fail early',()=>{
 assert.deepEqual(cadDrawingRescaledPosition([65,100],undefined,1,.5),[65,100]);
 for(const fn of [()=>cadDrawingUpdatedPosition([0,0],null,null,1),()=>cadDrawingUpdatedPosition([NaN,0],null,projection([0,0],[1,1]),1),()=>cadDrawingRescaledPosition([0,0],null,1,0),()=>cadDrawingProjectionCenter(projection([5,0],[1,1]))])assert.throws(fn);
});
test('all thirty-two new view anchors stay in drawable A4 and A3 paper areas',()=>{
 for(const size of [[297,210],[210,297],[420,297],[297,420]])for(let count=0;count<32;count++){
  const [x,y]=cadDrawingNewViewPosition(count,size);assert.ok(x>=40&&x<=size[0]-40);assert.ok(y>=40&&y<=size[1]-65);
 }
 assert.deepEqual(cadDrawingNewViewPosition(3,[297,210]),[165,145]);
});

test('three projected views clear each other, the print frame and the title block at native offsets',()=>{
 for (const [paper, expected] of [[[297,210],0.5], [[420,297],1], [[210,297],0.2], [[297,420],0.5]]) {
  const views = [
    {kind:'front',projection:projection([-92,0],[110,79.5])},
    {kind:'side',projection:projection([-52.5,0],[52.5,79.5])},
    {kind:'top',projection:projection([-92,-52.5],[110,52.5])},
  ];
  const sheet={views,annotations:[],scale:1}, original=structuredClone(views);
  assert.ok(arrangeCadDrawing(sheet,paper));
  assert.equal(sheet.scale,expected);
  const boxes=views.map(({position:[x,y],projection:{bounds:{min,max}}})=>({
   x1:x+min[0]*expected, x2:x+max[0]*expected, y1:y-max[1]*expected, y2:y-min[1]*expected,
  }));
  for (const b of boxes) assert.ok(b.x1>=10 && b.y1>=10 && b.x2<=paper[0]-10 && b.y2<=paper[1]-40);
  const [front,side,top]=boxes;
  assert.equal(front.x1,top.x1);
  assert.equal(front.y1,side.y1);
  assert.ok(side.x1-front.x2>=20 && top.y1-front.y2>=20);
  assert.deepEqual(views.map(v=>v.projection),original.map(v=>v.projection));
  const once=structuredClone(sheet);
  assert.ok(arrangeCadDrawing(sheet,paper));
  assert.deepEqual(sheet,once);
 }
});

test('layout leaves annotated, incomplete, individual-scale and oversized sheets untouched',()=>{
 const views=['front','side','top'].map(kind=>({kind,position:[70,51],projection:projection([1,1],[9,9])}));
 for(const change of [s=>s.annotations.push({}),s=>s.partsList={},s=>s.views.pop(),s=>s.views[2].scale=2,
    s=>delete s.views[1].projection,s=>s.views[0].projection.bounds.max[0]=1e6]){
  const sheet={views:structuredClone(views),annotations:[],scale:1};
  change(sheet);const before=structuredClone(sheet);
  assert.equal(arrangeCadDrawing(sheet,[297,210]),false);assert.deepEqual(sheet,before);
 }
});

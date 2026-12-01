import test from 'node:test';
import assert from 'node:assert/strict';
import {cutoutRect,toImagePoint,cutoutName,thinPoints,polygonArea,CUTOUT_MAX_PX} from './cutout-geometry.mjs';

const square=(x,y,s)=>[{x,y},{x:x+s,y},{x:x+s,y:y+s},{x,y:y+s}];
test('crop rectangle wraps the outline with padding and stays inside the image',()=>{
  const r=cutoutRect(square(100,50,200),1280,720);
  assert.deepEqual([r.x,r.y,r.width,r.height,r.scale],[92,42,216,216,1]);
  const edge=cutoutRect(square(0,0,100),1280,720);assert.deepEqual([edge.x,edge.y,edge.width,edge.height],[0,0,108,108]);
});
test('a stray click or a thin line is not a cutout',()=>{
  assert.equal(cutoutRect([{x:10,y:10},{x:11,y:11}],1280,720),null);
  assert.equal(cutoutRect(square(10,10,10),1280,720),null);
  assert.equal(cutoutRect([{x:0,y:0},{x:300,y:1},{x:600,y:2}],1280,720),null,'almost no area');
});
test('large cutouts are scaled to the reference size limit',()=>{
  const r=cutoutRect(square(0,0,4000),4032,3024);assert.ok(Math.max(r.outWidth,r.outHeight)<=CUTOUT_MAX_PX);assert.ok(r.scale<1);
});
test('pointer position maps through object-fit contain letterboxing',()=>{
  // 1280x720 image shown in a 640x640 box: 320 px of height used, 160 px bars top and bottom.
  assert.deepEqual(toImagePoint(320,320,{left:0,top:0,width:640,height:640},1280,720),{x:640,y:360});
  assert.deepEqual(toImagePoint(0,0,{left:0,top:0,width:640,height:640},1280,720),{x:0,y:0},'clamped');
});
test('names are trimmed, lose .png, and reject CSV/path characters',()=>{
  assert.equal(cutoutName('  窓際のカップ.png '),'窓際のカップ');
  for(const bad of ['','a|b','a/b','a\\b','x:y','x'.repeat(61),'..'])assert.equal(cutoutName(bad),null,bad);
});
test('dense pointer points are thinned and the area is the shoelace area',()=>{
  assert.equal(thinPoints([{x:0,y:0},{x:0.5,y:0},{x:3,y:0},{x:NaN,y:1}]).length,2);
  assert.equal(polygonArea(square(0,0,10)),100);
});

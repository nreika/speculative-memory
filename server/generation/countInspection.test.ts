import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectCountedImage} from './countInspection';
const d={count:2,persons:[{score:.9237,box:[386.8,446.2,812.8,717.5]},{score:.5315,box:[343.8,456.6,508.9,667]}],inferenceMs:119,elapsedMs:130};
const sourceActors=[{box:[380,440,440,280] as [number,number,number,number]}];
const good={ok:true,sourceCount:1,outputToSource:[0],reason:'One visible human'};
test('part-overlap retains raw count and requires exactly one existing inventory call',async()=>{
 let calls=0;const r=await inspectCountedImage({detection:d,expectedPeople:1,sourceActors,allowPartOverlap:true,inspect:async()=>{calls++;return good;}});
 assert.equal(calls,1);assert.equal(r.ok,true);assert.ok('detector' in r);if(!('detector' in r))throw Error('Missing raw detector evidence');assert.equal(r.detector.count,2);assert.equal(d.count,2);assert.equal(r.detector.vetoDeferredToExistingInventory,true);
});
test('negative, unknown, duplicate and unmatched inventory never become successful',async()=>{
 for(const verdict of [{...good,ok:false},{...good,ok:null,sourceCount:null},{...good,outputToSource:[0,0]},{...good,outputToSource:[-1]},{...good,sourceCount:2}]){
  let calls=0;const r=await inspectCountedImage({detection:d,expectedPeople:1,sourceActors,allowPartOverlap:true,inspect:async()=>{calls++;return verdict;}});assert.equal(calls,1);assert.notEqual(r.ok,true);
 }
});
test('inventory failure propagates to the existing unknown/rejection path',async()=>{
 await assert.rejects(inspectCountedImage({detection:d,expectedPeople:1,sourceActors,allowPartOverlap:true,inspect:async()=>{throw Error('truncated or unavailable');}}),/truncated/);
});
test('separate people, absent source proof and other engines retain the independent count veto',async()=>{
 for(const overrides of [{allowPartOverlap:false},{sourceActors:undefined},{sourceActors:[...sourceActors,...sourceActors]},{expectedPeople:0},{detection:{...d,persons:[d.persons[0],{score:.5315,box:[0,0,180,250]}]}}]){
  let calls=0;const r=await inspectCountedImage({detection:d,expectedPeople:1,sourceActors,allowPartOverlap:true,...overrides,inspect:async()=>{calls++;return good;}});assert.equal(calls,0);assert.notEqual(r.ok,true);
 }
});

// Real 2026-11-06 case: expected 2, detector found 3 because one background person got a second upper-body box.
const nestedD={count:3,persons:[{score:.9857,box:[638,170,1085,654]},{score:.8324,box:[354,197,587,591]},{score:.7057,box:[375,196,586,416]}],inferenceMs:100,elapsedMs:277};
const two={ok:true,sourceCount:2,outputToSource:[0,1],reason:'two people'};
test('nested upper-body box does not veto; the inventory inspection still decides',async()=>{
 let calls=0;const r=await inspectCountedImage({detection:nestedD,expectedPeople:2,allowPartOverlap:false,inspect:async()=>{calls++;return two;}});
 assert.equal(calls,1);assert.equal(r.ok,true);if(!('detector' in r))throw Error('no detector');assert.equal(r.detector.count,3);assert.equal((r.detector as any).nestedPartBoxes.length,1);
 const bad=await inspectCountedImage({detection:nestedD,expectedPeople:2,allowPartOverlap:false,inspect:async()=>({ok:false,sourceCount:2,outputToSource:[0,-1],reason:'unknown person'})});
 assert.equal(bad.ok,false);
});
test('a real extra person still vetoes even when another box is nested',async()=>{
 const withStranger={...nestedD,count:4,persons:[...nestedD.persons,{score:.98,box:[0,0,300,700]}]};
 let calls=0;const r=await inspectCountedImage({detection:withStranger,expectedPeople:2,allowPartOverlap:false,inspect:async()=>{calls++;return two;}});
 assert.equal(calls,0);assert.equal(r.ok,false);
 const stranger={count:3,persons:[{score:.9854,box:[27,0,378,717]},{score:.9824,box:[662,295,1068,701]},{score:.6708,box:[409,314,585,507]}],inferenceMs:1,elapsedMs:2};
 const r2=await inspectCountedImage({detection:stranger,expectedPeople:2,allowPartOverlap:false,inspect:async()=>{calls++;return two;}});assert.equal(calls,0);assert.equal(r2.ok,false);
});

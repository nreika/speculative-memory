// Issue 9 (2026-11-06): an empty-room scene that returns the NOW frame unedited must not be inspected or archived as rejected.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateImage,type ImageTrace} from './orchestrator';
import {generateUniquePeople,sameImageBytes,UNEDITED_SOURCE_REASON,type PeopleIntegrity} from './peopleIntegrity';
import {inspectAndCaption} from './combinedInspection';

const NOW='data:image/jpeg;base64,'+Buffer.from('fake-jpeg-NOW-frame-bytes').toString('base64');
const EDITED='data:image/png;base64,'+Buffer.from('fake-edited-bytes').toString('base64');
const EMPTY_PLAN='The room stays empty and nothing in it has been moved; only the light changes slightly.';
// What the VLM answered for the 2026-11-06_14-37-03 empty room (a jacket on a chair read as an incoherent body).
const JACKET_VERDICT:PeopleIntegrity={ok:false,sourceCount:0,outputToSource:[0],reason:'Person count, identity or uniqueness mismatch; incoherent_body: head, torso and arms do not form one body',defect:'incoherent_body'};

/** Same wiring as server.ts: generateImage feeds generateUniquePeople with the server's `unedited` predicate. */
async function runScene(generate:(trace:ImageTrace)=>Promise<string>){
 const trace:ImageTrace={};let inspections=0;const rejected:string[]=[];
 const result=await generateUniquePeople({
  generate:()=>generate(trace),
  inspect:async()=>{inspections++;return JACKET_VERDICT;},
  rejected:(image)=>{rejected.push(image);},
  maxAttempts:2,expectedPeople:0,onExhausted:'skip',
  unedited:candidate=>trace.noEdit===true||sameImageBytes(candidate,NOW),
 });
 return {result,inspections,rejected,trace};
}

test('no-edit empty room: the NOW frame is published with zero inspections and nothing archived as rejected',async()=>{
 const originalFetch=globalThis.fetch;let fetches=0;
 globalThis.fetch=(async()=>{fetches++;throw new Error('no model may be called');}) as typeof fetch;
 try{
  const {result,inspections,rejected,trace}=await runScene(trace=>generateImage({originalImageDataUrl:NOW,predictionPrompt:EMPTY_PLAN,presence:0,imageBackend:'local',trace}));
  assert.equal(trace.noEdit,true);
  assert.match(String(trace.editInstruction),/^\(no edit: empty room/);
  assert.equal(inspections,0);
  assert.deepEqual(rejected,[]);
  assert.equal(fetches,0);
  assert.ok(!('defect' in result));
  assert.equal(result.image,NOW);
  assert.equal(result.unedited,true);
  assert.equal(result.attempts,1);
  assert.equal(result.verdict.ok,true);
  assert.equal(result.verdict.reason,UNEDITED_SOURCE_REASON);
 }finally{globalThis.fetch=originalFetch;}
});

test('any output whose bytes equal NOW (different data URL prefix) is not inspected',async()=>{
 const samePng='data:image/png;base64,'+NOW.split(',')[1];
 const {result,inspections,rejected}=await runScene(async()=>samePng);
 assert.equal(inspections,0);assert.deepEqual(rejected,[]);assert.equal((result as any).unedited,true);
});

test('a real edit is still inspected and rejected as before',async()=>{
 const {result,inspections,rejected}=await runScene(async()=>EDITED);
 assert.equal(inspections,2);
 assert.deepEqual(rejected,[EDITED,EDITED]);
 assert.ok('defect' in result&&result.defect==='incoherent_body');
});

test('a stale noEdit flag from an earlier call is cleared by the next generateImage call',async()=>{
 // The reference-cast guard throws synchronously before any backend; fetch is stubbed anyway so nothing can leave the machine.
 const originalFetch=globalThis.fetch;let fetches=0;
 globalThis.fetch=(async()=>{fetches++;throw new Error('no model may be called');}) as typeof fetch;
 try{
  const trace:ImageTrace={noEdit:true};
  await assert.rejects(generateImage({originalImageDataUrl:NOW,predictionPrompt:EMPTY_PLAN,presence:0,referenceCast:{sourcePeople:[],references:[]},imageBackend:'local',localImageEngine:'qwen-image-edit' as any,trace}),/Reference cast requires/);
  assert.equal(trace.noEdit,undefined);assert.equal(fetches,0);
 }finally{globalThis.fetch=originalFetch;}
});

test('inspectAndCaption: output equal to NOW cannot reject on incoherent_body (sourceCount 0, no VLM call)',async()=>{
 const originalFetch=globalThis.fetch;let fetches=0;
 globalThis.fetch=(async()=>{fetches++;return new Response(JSON.stringify({response:JSON.stringify({people:[{sourceIndex:0,bodyCoherent:false}]})}));}) as typeof fetch;
 try{
  const v=await inspectAndCaption(NOW,'data:image/png;base64,'+NOW.split(',')[1],0,30,[],undefined,NOW,[],EMPTY_PLAN,false);
  assert.equal(v.ok,true);assert.equal(v.sourceCount,0);assert.deepEqual(v.outputToSource,[]);assert.equal(v.defect,undefined);
  assert.equal(fetches,0);
 }finally{globalThis.fetch=originalFetch;}
});

test('sameImageBytes',()=>{
 assert.equal(sameImageBytes(NOW,NOW),true);
 assert.equal(sameImageBytes(NOW,EDITED),false);
 assert.equal(sameImageBytes(NOW,''),false);
 assert.equal(sameImageBytes(NOW,undefined),false);
});

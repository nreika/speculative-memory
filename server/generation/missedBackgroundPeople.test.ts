import test from 'node:test';
import assert from 'node:assert/strict';
import {smallBackgroundFlags,judgeMissedBackgroundPeople,applyMissedBackground,type PeopleCounter} from './missedBackgroundPeople';
import {confirmMissedPeople} from './combinedInspection';
import type {PeopleIntegrity} from './peopleIntegrity';

// Describe output of the two QA captures (2026-11-06).
const nap=[{position:'left front',headBox:[147,350,378,840]},{position:'center background',headBox:[395,10,478,200]},{position:'right background',headBox:[838,80,897,175]}];
const wave=[{position:'center front',headBox:[378,325,618,720]},{position:'background left',headBox:[128,180,180,300]},{position:'background right',headBox:[838,87,895,180]}];
const OUT='data:image/png;base64,AAAA',SRC='data:image/png;base64,BBBB';
const counter=(n:number):PeopleCounter&{calls:number}=>{const f=(async()=>{f.calls++;return {count:n};}) as any;f.calls=0;return f;};
const base:PeopleIntegrity={ok:false,sourceCount:3,outputToSource:[0],reason:'Person count, identity or uniqueness mismatch'};

// 16:45:12 (all scenes rejected for 8 minutes): standing background people with loose boxes 17-22 % high.
const four=[{position:'center front',headBox:[218,285,458,692]},{position:'background left',headBox:[25,68,85,285]},{position:'background center',headBox:[120,95,225,305]},{position:'background center',headBox:[268,105,315,275]}];
test('smallBackgroundFlags: small heads in the background; front or unknown-size people are main people', () => {
  assert.deepEqual(smallBackgroundFlags(nap),[false,true,true]);
  assert.deepEqual(smallBackgroundFlags(wave),[false,true,true]);
  assert.deepEqual(smallBackgroundFlags(four),[false,true,true,true]);
  // Only background people (nobody bigger): they are the main people.
  assert.deepEqual(smallBackgroundFlags(four.slice(1,3)),[false,false]);
  const main=four[0];
  assert.equal(smallBackgroundFlags([main,{position:'right front',headBox:[700,0,840,150]}])[1],false); // front, head 15 % high
  assert.equal(smallBackgroundFlags([main,{position:'right',headBox:[970,400,1000,480]}])[1],true);       // tiny head anywhere
  assert.equal(smallBackgroundFlags([main,{position:'background',headBox:null}])[1],false);               // size unknown
  assert.equal(smallBackgroundFlags([main,{position:'center background',headBox:[300,0,450,320]}])[1],false); // 79 % of the main person
});

test('judgeMissedBackgroundPeople: the QA cases (only the main person listed) are accepted', async () => {
  for(const people of [nap,wave,four]){
    const c=counter(1);
    const r=await judgeMissedBackgroundPeople({outputToSource:[0],people,expected:people.length,output:OUT,count:c});
    assert.equal(r?.accepted,true);assert.equal(r?.main,1);assert.equal(r?.small,people.length-1);assert.equal(c.calls,1);
  }
});

test('judgeMissedBackgroundPeople: a main person missing, duplicates, added people or no detector keep the rejection', async () => {
  const two=[...nap.slice(0,1),{position:'right front',headBox:[700,100,900,500]},nap[1]]; // two main people + one small
  assert.equal((await judgeMissedBackgroundPeople({outputToSource:[0],people:two,expected:3,output:OUT,count:counter(3)}))?.accepted,false);
  assert.match((await judgeMissedBackgroundPeople({outputToSource:[0],people:two,expected:3,output:OUT,count:counter(3)}))!.why,/listed 1 of 2 main/);
  // The VLM listed one person but the detector sees nobody big enough: the main person may be gone.
  const none=await judgeMissedBackgroundPeople({outputToSource:[0],people:nap,expected:3,output:OUT,count:counter(0)});
  assert.equal(none?.accepted,false);assert.match(none!.why,/detector found 0 of 1/);
  const c=counter(3);
  assert.equal(await judgeMissedBackgroundPeople({outputToSource:[0,0],people:nap,expected:3,output:OUT,count:c}),null);
  assert.equal(await judgeMissedBackgroundPeople({outputToSource:[0,-1],people:nap,expected:3,output:OUT,count:c}),null);
  assert.equal(await judgeMissedBackgroundPeople({outputToSource:[0,1,2],people:nap,expected:3,output:OUT,count:c}),null);
  assert.equal(await judgeMissedBackgroundPeople({outputToSource:[],people:[nap[0]],expected:1,output:OUT,count:c}),null);
  assert.equal(await judgeMissedBackgroundPeople({outputToSource:[0],people:[nap[0],{position:'right front',headBox:[700,100,900,500]}],expected:2,output:OUT,count:c}),null); // nobody small
  assert.equal(c.calls,0);
  const broken:PeopleCounter=async()=>{throw new Error('worker down');};
  assert.equal(await judgeMissedBackgroundPeople({outputToSource:[0],people:nap,expected:3,output:OUT,count:broken}),null);
});

test('applyMissedBackground / confirmMissedPeople: verdict text and the behind-view exclusion', async () => {
  const ok=await confirmMissedPeople({...base},{source:SRC,output:OUT,frameSource:SRC,people:wave,expected:3,count:counter(2)});
  assert.equal(ok.ok,true);assert.match(ok.reason,/^Every main person appears once \(listed 1 of 3; the 2 not listed are small background people/);
  const refused=await confirmMissedPeople({...base},{source:SRC,output:OUT,frameSource:SRC,people:wave,expected:3,count:counter(0)});
  assert.equal(refused.ok,false);assert.match(refused.reason,/mismatch; the person detector found 0 of 1 main people/);
  const c=counter(3);
  assert.equal((await confirmMissedPeople({...base},{source:SRC,output:OUT,frameSource:'data:image/png;base64,CCCC',people:wave,expected:3,count:c})).ok,false);
  assert.equal(c.calls,0);
  const pass={ok:true,sourceCount:3,outputToSource:[0,1,2],reason:'Every original person appears once'};
  assert.equal(await confirmMissedPeople(pass,{source:SRC,output:OUT,frameSource:SRC,people:wave,expected:3,count:c}),pass);
  assert.equal(applyMissedBackground(base,null),base);
});

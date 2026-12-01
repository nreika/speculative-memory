import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePeopleIntegrity, generateUniquePeople, targetedCorrection, type PeopleIntegrity } from './peopleIntegrity';

test('reject a duplicate identity even when two output people match the original count', () => {
  assert.equal(parsePeopleIntegrity({ sourceCount: 2, outputToSource: [0,0] }, 2).ok, false);
  assert.equal(parsePeopleIntegrity({ sourceCount: 1, outputToSource: [0,0] }, 1).ok, false);
  assert.equal(parsePeopleIntegrity({ sourceCount: 2, outputToSource: [1,0] }, 2).ok, true);
  assert.equal(parsePeopleIntegrity({ sourceCount: 2, outputToSource: [0,-1] }, 2).ok, false);
  assert.equal(parsePeopleIntegrity({ sourceCount: 2, outputToSource: [0] }, 2).ok, false);
  assert.equal(parsePeopleIntegrity({ sourceCount: 1, outputToSource: [0] }, 2).ok, false);
  assert.equal(parsePeopleIntegrity({ sourceCount: 0, outputToSource: [] }, 0).ok, true);
  assert.equal(parsePeopleIntegrity('bad', 1).ok, null);
});

test('never returns the rejected output; retries once with correction', async () => {
  const rejected: string[] = [];
  const result = await generateUniquePeople({
    generate: async (attempt, correction) => { if (attempt) assert.match(correction,/exactly once/); return 'image'+attempt; },
    inspect: async image => parsePeopleIntegrity({sourceCount:2,outputToSource:image==='image0'?[0,0]:[0,1]},2),
    rejected: image => { rejected.push(image); },
  });
  assert.equal(result.image,'image1');
  assert.equal(result.attempts,2);
  assert.deepEqual(rejected,['image0']);
});

test('failed or unknown checks block publication rather than falling back to an unverified image', async () => {
  let rejected = 0;
  await assert.rejects(generateUniquePeople({ generate: async ()=>'bad', inspect: async ()=>{throw new Error('offline');}, rejected:()=>{rejected++;} }),/no image published/);
  assert.equal(rejected,2);
});

const belongingsVerdict: PeopleIntegrity = { ok: false, sourceCount: 1, outputToSource: [0], defect: 'missing_belongings', reason: 'missing_belongings: not visible in the output: blue backpack' };

test('second attempt names the first defect (missing belongings / framing / hands)', async () => {
  const corrections: string[] = [];
  const result = await generateUniquePeople({
    generate: async (attempt, correction) => { corrections.push(correction); return 'image'+attempt; },
    inspect: async image => image==='image0' ? { ...belongingsVerdict } : { ok: true, sourceCount: 1, outputToSource: [0], reason: 'ok' } as PeopleIntegrity,
    rejected: () => {}, maxAttempts: 2, expectedPeople: 1, onExhausted: 'skip',
  });
  assert.equal(result.image,'image1');
  assert.equal(corrections[0],'');
  assert.match(corrections[1],/The blue backpack must remain fully visible exactly where it is in the input; the person stands beside it, not in front of it\./);
  assert.doesNotMatch(corrections[1],/exactly once/);
  assert.match(targetedCorrection({ ok:false, sourceCount:1, outputToSource:[0], defect:'framing_drift', reason:'framing_drift: output frame differs from the source (dy -5.2%, rotation -2.7 deg)' }),/exact framing, scale and rotation/);
  assert.match(targetedCorrection({ ok:false, sourceCount:1, outputToSource:[0], defect:'extra_hand', reason:'extra_hand: finished person 1 shows 3 hands; missing_belongings: not visible in the output: black jacket, blue backpack' }),/exactly two hands[\s\S]*The black jacket and the blue backpack|The black jacket and the blue backpack[\s\S]*exactly two hands/);
  assert.match(targetedCorrection({ ok:false, sourceCount:0, outputToSource:[-1], reason:'Expected 0 people, found 1' },{expectedPeople:0}),/No person may appear/);
});

test('two rejections skip the scene instead of failing the capture; undecidable skips too', async () => {
  const rejected: number[] = [];
  const result = await generateUniquePeople({
    generate: async attempt => 'bad'+attempt, inspect: async () => ({ ...belongingsVerdict }),
    rejected: (_i, _v, attempt) => { rejected.push(attempt); }, maxAttempts: 2, expectedPeople: 1, onExhausted: 'skip',
  });
  assert.equal(result.skipped,true);
  assert.equal(result.image,undefined);
  assert.equal('defect' in result && result.defect,'missing_belongings');
  assert.deepEqual(rejected,[1,2]);
  // 2026-10-20: an undecidable verdict skips the scene too (the capture keeps the previous image); 'throw' mode still throws.
  const unknown = await generateUniquePeople({ generate: async ()=>'x', inspect: async ()=>{throw new Error('offline');}, rejected:()=>{}, onExhausted:'skip' });
  assert.equal(unknown.skipped,true);assert.equal('defect' in unknown && unknown.defect,'inspection_unavailable');assert.equal(unknown.image,undefined);
  await assert.rejects(generateUniquePeople({ generate: async ()=>'x', inspect: async ()=>{throw new Error('offline');}, rejected:()=>{} }),/no image published/);
});

test('occupied path unchanged: identity rejection retries with the identity correction, default still throws', async () => {
  const corrections: string[] = [];
  await assert.rejects(generateUniquePeople({
    generate: async (attempt, correction) => { corrections.push(correction); return 'image'+attempt; },
    inspect: async () => parsePeopleIntegrity({sourceCount:2,outputToSource:[0,0]},2),
    rejected: () => {},
  }),/failed after 2 attempts/);
  assert.equal(corrections[1],'Render each original individual exactly once. Keep the original person-to-clothes and person-to-belongings assignments. Fully erase each moved body from its previous position. The reference portraits identify the existing people only.');
});

test('incoherent body or missing action gets one rebuild even with a single-attempt engine; a missing action still publishes after it', async () => {
  const {generateUniquePeople}=await import('./peopleIntegrity');
  const calls:string[]=[];
  const r=await generateUniquePeople({maxAttempts:1,onExhausted:'skip',plannedAction:'turns around',generate:async(a,c)=>{calls.push(c);return 'img'+a;},rejected:()=>{},
    inspect:async()=>({ok:false,sourceCount:1,outputToSource:[0],reason:'action_not_shown: x',defect:'action_not_shown'} as any)});
  assert.equal(calls.length,2);assert.match(calls[1],/turns around/);assert.equal((r as any).actionMismatch,true);assert.equal((r as any).image,'img1');
  const s=await generateUniquePeople({maxAttempts:1,onExhausted:'skip',generate:async()=>'i',rejected:()=>{},inspect:async()=>({ok:false,sourceCount:1,outputToSource:[0],reason:'incoherent_body: x',defect:'incoherent_body'} as any)});
  assert.equal((s as any).skipped,true);assert.equal((s as any).defect,'incoherent_body');
});

test('a person drawn too large gets one rebuild with the size anchor even on a single-attempt engine', async () => {
  const {generateUniquePeople,targetedCorrection}=await import('./peopleIntegrity');
  const calls:string[]=[];
  const r=await generateUniquePeople({maxAttempts:1,onExhausted:'skip',sizeAnchor:'The person was drawn too large or too close. Small and far away.',generate:async(a,c)=>{calls.push(c);return 'img'+a;},rejected:()=>{},
    inspect:async()=>({ok:false,sourceCount:0,outputToSource:[0],reason:'person_too_large: fills 70%',defect:'person_too_large'} as any)});
  assert.equal(calls.length,2);assert.match(calls[1],/too large or too close/);assert.equal((r as any).skipped,true);assert.equal((r as any).defect,'person_too_large');
  assert.match(targetedCorrection({ok:false,sourceCount:0,outputToSource:[],reason:'person_too_large: x',defect:'person_too_large'} as any,{sizeAnchor:'ANCHOR'}),/ANCHOR/);
});

test('no-change scene (Tone < 0.15): the first framing_drift rejection stops without a retry so the caller shows NOW', async () => {
  const drift: PeopleIntegrity = { ok: false, sourceCount: 0, outputToSource: [], reason: 'framing_drift: output frame differs from the source (scale 0.900)', defect: 'framing_drift' };
  const calm = (tone: number) => (v: PeopleIntegrity) => v.defect === 'framing_drift' && tone < 0.15;
  let generated = 0, inspected = 0; const rejected: number[] = [];
  const result = await generateUniquePeople({ generate: async () => { generated++; return 'zoomed'; }, inspect: async () => { inspected++; return drift; }, rejected: (_i, _v, a) => { rejected.push(a); }, maxAttempts: 2, onExhausted: 'skip', noRetry: calm(0) });
  assert.equal(generated, 1); assert.equal(inspected, 1); assert.deepEqual(rejected, [1]);
  assert.ok('defect' in result && result.defect === 'framing_drift' && result.attempts === 1);
  // A scene with real change (Tone 0.65) keeps the retry.
  generated = 0;
  const moving = await generateUniquePeople({ generate: async () => { generated++; return 'zoomed'; }, inspect: async () => drift, rejected: () => {}, maxAttempts: 2, onExhausted: 'skip', noRetry: calm(0.65) });
  assert.equal(generated, 2); assert.ok('defect' in moving && moving.attempts === 2);
  // Another defect on a calm scene keeps the retry too.
  generated = 0;
  await generateUniquePeople({ generate: async () => { generated++; return 'x'; }, inspect: async () => ({ ...drift, defect: 'incoherent_body' }), rejected: () => {}, maxAttempts: 2, onExhausted: 'skip', noRetry: calm(0) });
  assert.equal(generated, 2);
});

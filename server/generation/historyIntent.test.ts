import test from 'node:test';
import assert from 'node:assert/strict';
import {intentScenes,buildIntentPrompt,parseIntents,predictHistoryIntents,type IntentScene} from './historyIntent';
import {planScenariosLocal} from './vlmClient';

const history=[
 '[16:30, 15 min ago] A person with short dark hair in a blue shirt is seated at a desk, smiling and looking forward.',
 '[16:37, 8 min ago] A person in a blue shirt sits at a desk, looking down at a laptop.',
 '[16:43, 2 min ago] A person seated at a desk in the foreground, looking down, typing.',
];
const people=[{position:'center front',pose:'seated at the desk',clothes:'blue shirt',facing:'toward',hair:'short dark hair',holding:''}] as any;
const scenes:IntentScene[]=[{key:'gen_a',distanceSec:30,tone:1},{key:'gen_b',distanceSec:30,tone:0}];
const answer=(o:Record<string,unknown>)=>JSON.stringify({goal:'finishing a report on the laptop',goal_ja:'ノートパソコンで報告書を仕上げようとしている',...o});
const A='The person in the blue shirt leans toward the laptop and types with both hands; both hands rest on the keyboard and the eyes look at the screen.';
const B='The person in the blue shirt keeps the left hand on the keyboard and lifts the right hand to the touchpad; seated, head slightly lowered toward the screen.';

test('intentScenes: future scenes without an operator direction only', () => {
 assert.deepEqual(intentScenes({distances:[30,30,-30],tones:[1,0,0.65],directions:{gen_a:'片手を振ってる。'}}).map(s=>s.key),['gen_b']);
 assert.deepEqual(intentScenes({distances:[30,15,-30],tones:[1.4,-1,0.65],directions:{}}),[{key:'gen_a',distanceSec:30,tone:1},{key:'gen_b',distanceSec:15,tone:0}]);
 assert.deepEqual(intentScenes({distances:[-30,-60,-90],tones:[1,1,1],directions:{}}),[]);
 assert.deepEqual(intentScenes({distances:[30,30,-30],tones:[1,1,1],directions:{gen_a:'  ',gen_b:''}}).map(s=>s.key),['gen_a','gen_b']);
});

test('buildIntentPrompt: history, people, tone and time per scene; back-view rule only for a person facing away', () => {
 const p=buildIntentPrompt({history,people,objects:['laptop','keyboard'],scenes});
 assert.match(p,/SCENE HISTORY[\s\S]*1\. \[16:30[\s\S]*3\. \[16:43/);
 assert.match(p,/wearing blue shirt; hair: short dark hair; at the center front; seated at the desk; facing toward/);
 assert.match(p,/OBJECTS VISIBLE NOW: laptop, keyboard\./);
 assert.match(p,/Scene A: 30 seconds after this photo, Tone 1\.00\.\nScene B: 30 seconds after this photo, Tone 0\.00\./);
 assert.match(p,/FINAL position of BOTH hands/);
 assert.doesNotMatch(p,/seen from behind/);
 assert.match(buildIntentPrompt({history,people:[{...people[0],facing:'away'}],objects:[],scenes}),/facing away from the camera stays seen from behind/);
});

test('parseIntents: valid scenes kept; strangers, theatre, duplicates and malformed answers dropped', () => {
 const ok=parseIntents(answer({scenes:[{scene:'A',action:A,caption:'The person types on the laptop.'},{scene:'b',action:B,caption:'The person moves to the touchpad.'}]}),scenes,1);
 assert.deepEqual(Object.keys(ok),['gen_a','gen_b']);
 assert.equal(ok.gen_a!.goalJa,'ノートパソコンで報告書を仕上げようとしている');assert.equal(ok.gen_b!.en,B);
 const bad=parseIntents(answer({scenes:[{scene:'A',action:'Another person enters and sits next to the person in the blue shirt.',caption:'x y'},{scene:'B',action:'The person in the blue shirt jumps up and dances beside the desk with both arms high.',caption:'dances'}]}),scenes,1);
 assert.deepEqual(bad,{});
 assert.deepEqual(Object.keys(parseIntents(answer({scenes:[{scene:'A',action:A,caption:'c'},{scene:'B',action:A,caption:'c'}]}),scenes,1)),['gen_a']);
 assert.deepEqual(parseIntents(answer({scenes:[{scene:'A',action:'Typing.',caption:'c'}]}),scenes,1),{});
 assert.deepEqual(parseIntents('not json',scenes,1),{});
 assert.deepEqual(parseIntents(JSON.stringify({scenes:[{scene:'A',action:A,caption:'c'}]}),scenes,1),{});// no goal
 assert.equal(parseIntents(answer({goal_ja:'finishing the report',scenes:[{scene:'A',action:A,caption:'c'}]}),scenes,1).gen_a!.goalJa,'');// not Japanese
 // An object that is not visible NOW (only the History named it) is not drawn in.
 const cup='The person in the blue shirt picks up the cup with the right hand and drinks; the left hand stays on the keyboard, eyes on the screen.';
 assert.deepEqual(parseIntents(answer({scenes:[{scene:'A',action:cup,caption:'c'}]}),scenes,1,'laptop keyboard seated at the desk'),{});
 assert.deepEqual(Object.keys(parseIntents(answer({scenes:[{scene:'A',action:cup,caption:'c'}]}),scenes,1,'laptop keyboard white cup')),['gen_a']);
});

test('predictHistoryIntents: one call; nothing without history or people; a failure is null', async () => {
 let calls=0;
 const llm=async(prompt:string)=>{calls++;assert.match(prompt,/SCENE HISTORY/);return answer({scenes:[{scene:'A',action:A,caption:'The person types.'}]});};
 const r=await predictHistoryIntents({history,people,objects:['laptop','keyboard'],scenes,llm});
 assert.equal(calls,1);assert.deepEqual(Object.keys(r!.intents),['gen_a']);
 assert.equal(await predictHistoryIntents({history:[],people,scenes,llm}),null);
 assert.equal(await predictHistoryIntents({history,people:[],scenes,llm}),null);
 assert.equal(calls,1);
 assert.equal(await predictHistoryIntents({history,people,scenes,llm:async()=>{throw new Error('down');}}),null);
});

test('planner: an intent replaces the planner text of its scene; an operator direction wins; the guard records it', async t => {
 t.mock.method(globalThis,'fetch',async(_url:unknown,init?:RequestInit)=>{
  const body=JSON.parse(String(init?.body));
  if(!body.images)return new Response(JSON.stringify({response:JSON.stringify({scene:'机の人物。',items:['ノートパソコンで入力している。','手を振っている。','前傾していた。']})}));
  return new Response(JSON.stringify({response:JSON.stringify({clock_visible:false,scene_description:'A person in a blue shirt sits at a desk with a laptop.',scenarios:['The person turns their head left.','The person leans back in the chair.','The person leans forward.'].map(prediction_prompt=>({prediction_prompt,scenario_description:'temporary'}))}),done_reason:'stop'}));
 });
 const trace:any={};
 const intent={goal:'finishing a report',goalJa:'報告書を仕上げようとしている',en:A,caption:'The person types on the laptop.'};
 const out=await planScenariosLocal({imageDataUrl:'data:image/jpeg;base64,dGVzdA==',prompt:'p',scenarioCount:3,people,detector:{person:true,count:1,elapsedMs:0},
  sceneExtras:{gen_b:'手を振る'},sceneDistances:[30,30,-30],trace,historyIntents:{gen_a:intent,gen_b:{...intent,en:B}}});
 assert.equal(out[0].prediction_prompt,A);
 assert.match(out[1].prediction_prompt,/waves one hand/);// the operator direction, not the intent
 assert.deepEqual(Object.keys(trace.guard.historyIntent),['gen_a']);
 assert.notEqual(out[2].prediction_prompt,A);
});

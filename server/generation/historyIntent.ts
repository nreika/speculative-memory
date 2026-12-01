/** History-based intent (2026-11-06, operator: 「指示が入力されていないときは、History から登場人物が次にしたい行動を予測して
 * 詳細にプロンプトを記述して生成を行ってね」).
 * For a FUTURE scene with no operator direction and visible people, one text-only call (local Ollama, never paid) reads the
 * scene History (oldest first) and the people of this frame, infers what each person is trying to do, and writes the next
 * concrete step toward that goal at the scene's time distance: who, which hand, which visible object, the final position of
 * BOTH hands, posture and head/gaze. The planner's own text for that scene is replaced by it (like an operator direction, but
 * lower priority: operator directions always win, and the person / object / back-view rules still apply).
 * Past scenes keep the existing HISTORY / STATE LEDGER rule (an earlier moment of the same activity). */
import {sharedOllamaContextLength} from './sharedOllamaContext';
import type {PersonInfo} from './peopleDescribe';
import {inventsObject} from './toneEnforce';

export type SceneKey='gen_a'|'gen_b'|'gen_c';
export interface IntentScene {key:SceneKey;distanceSec:number;tone:number}
export interface HistoryIntent {goal:string;goalJa:string;en:string;caption:string}
export type IntentLlm=(prompt:string,signal?:AbortSignal)=>Promise<string>;
export type SceneIntents=Partial<Record<SceneKey,HistoryIntent>>;

const LETTER:Record<SceneKey,string>={gen_a:'A',gen_b:'B',gen_c:'C'};
const MAX_ACTION=700,MAX_GOAL=200,MAX_CAPTION=200;
/** No stranger, no copy, no theatre (HANDOVER 1-12 / 1-14). */
const NEW_PERSON=/\b(?:another|new|second|third|extra|unknown)\s+(?:person|man|woman|people|figure)\b|\bsomeone\b|\bstranger\b|\benters?\b|\bwalks? in\b|\bappears?\b/i;
const THEATRICAL=/\b(?:danc\w*|jump\w*|leap\w*|shout\w*|scream\w*|yell\w*|cartwheel\w*|bows? deeply|salut\w*|pirouett\w*|kneel\w*)\b/i;
const PERSON_SUBJECT=/^(?:the|a|an)\s+(?:\w+\s+){0,6}?(?:person|man|woman|people|one)\b/i;

const span=(sec:number)=>{const a=Math.abs(Math.round(sec)),m=Math.floor(a/60),s=a%60;return `${m?`${m} minute${m>1?'s':''} `:''}${s||!m?`${s} seconds`:''}`.trim();};
const personLine=(p:PersonInfo,i:number)=>`${i+1}. ${[p.clothes&&`wearing ${p.clothes}`,p.hair&&`hair: ${p.hair}`,p.position&&`at the ${p.position}`,p.pose,p.facing&&`facing ${p.facing}`,p.holding&&`holding ${p.holding}`].filter(Boolean).join('; ')}`;

/** Future scenes that get an intent: positive distance, no operator direction. */
export function intentScenes(args:{distances:number[];tones:number[];directions:Partial<Record<SceneKey,string|undefined>>}):IntentScene[] {
 return (['gen_a','gen_b','gen_c'] as SceneKey[]).flatMap((key,i)=>{
  const d=args.distances[i];
  if(!(typeof d==='number'&&d>0)||String(args.directions[key]??'').trim())return [];
  return [{key,distanceSec:d,tone:Math.min(1,Math.max(0,args.tones[i]??0.5))}];
 });
}

export function buildIntentPrompt(args:{history:string[];people:PersonInfo[];objects:string[];scenes:IntentScene[]}):string {
 return [
  'You predict what people in a fixed camera photo will do next, from what they have been doing.',
  'SCENE HISTORY in this room (oldest first; observations of earlier photos, they may omit things):',
  ...args.history.map((h,i)=>`${i+1}. ${h}`),
  'PEOPLE VISIBLE NOW (only these people exist; describe them by their clothes):',
  ...args.people.map(personLine),
  args.objects.length?`OBJECTS VISIBLE NOW: ${args.objects.join(', ')}.`:'',
  'First infer, from the HISTORY and the present pose, what the main person is trying to do or wants to do next (their goal; e.g. finishing a task on the laptop, getting ready to leave, taking a break).',
  'Then, for EACH scene below, write the next concrete step toward that goal at that moment after this photo. The longer the time, the further along the goal. Tone 0 = a small, calm change; Tone 1 = a big but ordinary everyday movement (never theatrical).',
  ...args.scenes.map(s=>`Scene ${LETTER[s.key]}: ${span(s.distanceSec)} after this photo, Tone ${s.tone.toFixed(2)}.`),
  'For each scene, "action" is an image-EDIT instruction of 2 or 3 sentences: name the person by clothes (e.g. "The person in the blue shirt"), say what they do, which hand does what with which VISIBLE object, the FINAL position of BOTH hands, the posture (seated / standing / leaning) and where the head and eyes point.',
  ...(args.people.some(p=>/away|back/i.test(String(p.facing??'')))?['A person facing away from the camera stays seen from behind: for them never mention the face, eyes, gaze or expression; describe the arms, hands, shoulders and head direction only.']:[]),
  'Rules: only the visible people and objects; nobody new enters and nobody is duplicated; every person keeps two arms and two hands; do not change clothes, hair, the room, the camera or the lighting; the scenes of one photo must differ from each other.',
  '"caption" is ONE short English sentence (max 15 words) saying what the person does, for a subtitle.',
  '"goal_ja" is the same goal in short natural Japanese (max 40 characters, plain form, e.g. "ノートパソコンでの作業を終えようとしている").',
  'Return ONLY JSON: {"goal":"...","goal_ja":"...","scenes":[{"scene":"A","action":"...","caption":"..."}]}',
 ].filter(Boolean).join('\n');
}

/** Validated intents per scene key; scenes with a bad answer are left out (the normal planner text stays). */
/** known: words of what is visible NOW (objects, the people's pose / holding / worn); an object only the History names may be gone. */
export function parseIntents(raw:string,scenes:IntentScene[],peopleCount:number,known?:string):Partial<Record<SceneKey,HistoryIntent>> {
 let v:any;try{v=JSON.parse(raw||'{}');}catch{return {};}
 const goal=typeof v?.goal==='string'?v.goal.trim().slice(0,MAX_GOAL):'';
 if(!goal||!Array.isArray(v?.scenes))return {};
 // Display text is Japanese (HANDOVER 1-15): a goal_ja without Japanese characters is dropped (the note then names no goal).
 const ja=typeof v?.goal_ja==='string'?v.goal_ja.replace(/\s+/g,' ').trim().slice(0,60):'';
 const goalJa=/[぀-ヿ一-鿿]/.test(ja)&&!/[a-zA-Z]{4,}/.test(ja)?ja:'';
 const out:Partial<Record<SceneKey,HistoryIntent>>={};
 for(const s of scenes){
  const hit=v.scenes.find((x:any)=>String(x?.scene??'').trim().toUpperCase()===LETTER[s.key]);
  const en=typeof hit?.action==='string'?hit.action.replace(/\s+/g,' ').trim():'';
  const caption=typeof hit?.caption==='string'?hit.caption.replace(/\s+/g,' ').trim().slice(0,MAX_CAPTION):'';
  if(en.length<20||en.length>MAX_ACTION||!caption||!PERSON_SUBJECT.test(en))continue;
  if(NEW_PERSON.test(en)||NEW_PERSON.test(caption)||THEATRICAL.test(en))continue;
  if(peopleCount<2&&/\b(?:other|both)\s+(?:person|people)\b/i.test(en))continue;
  if(known!==undefined&&inventsObject(en,known,[]))continue;
  if(Object.values(out).some(o=>o!.en===en))continue;
  out[s.key]={goal,goalJa,en,caption};
 }
 return out;
}

const ollama:IntentLlm=async(prompt,signal)=>{
 const url=(process.env.OLLAMA_URL||'http://127.0.0.1:11434').replace(/\/$/,'');
 const res=await fetch(url+'/api/generate',{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({model:process.env.VLM_MODEL||'gemma3:latest',prompt,stream:false,think:false,format:'json',keep_alive:process.env.VLM_PHASE_KEEP_ALIVE??'2m',
   options:{temperature:0.6,num_predict:900,num_ctx:sharedOllamaContextLength()}}),
  signal:signal?AbortSignal.any([signal,AbortSignal.timeout(40000)]):AbortSignal.timeout(40000)});
 if(!res.ok)throw new Error('intent HTTP '+res.status);
 const j=await res.json() as {response?:string;done_reason?:string};
 if(j.done_reason==='length')throw new Error('intent truncated');
 return j.response||'{}';
};

/** null when there is nothing to do or the call fails (the capture continues with the normal planner). */
export async function predictHistoryIntents(args:{history:string[];people:PersonInfo[];objects?:string[];scenes:IntentScene[];signal?:AbortSignal;llm?:IntentLlm}):Promise<{intents:Partial<Record<SceneKey,HistoryIntent>>;ms:number}|null> {
 if(!args.history.length||!args.people.length||!args.scenes.length)return null;
 const started=Date.now();
 try{
  const raw=await (args.llm??ollama)(buildIntentPrompt({history:args.history.slice(-8),people:args.people,objects:(args.objects??[]).slice(0,12),scenes:args.scenes}),args.signal);
  const known=[...(args.objects??[]),...args.people.flatMap(p=>[p.pose,p.holding,(p as {worn?:string}).worn,p.position])].filter(Boolean).join(' ');
  const intents=parseIntents(raw,args.scenes,args.people.length,known);
  return Object.keys(intents).length?{intents,ms:Date.now()-started}:null;
 }catch(error){args.signal?.throwIfAborted();return null;}
}

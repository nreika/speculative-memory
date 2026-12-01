/** Caption from what the image really shows (2026-11-06 17:17:54 C, operator: 「これDescriptionと画像があってないよ」).
 * The direction was 「後ろを振り返る」 but the image showed the person still facing forward with the object; the caption kept the
 * direction text. When the planned action is still not drawn after the rebuild (actionMismatch), the actor's visible action is
 * described in one English sentence from the published image (local Ollama, one call) and translated like every caption.
 * The inspection's own observation caption ("2人の人物が写っている…") lists people, it is not a caption. */
import {sharedOllamaContextLength} from './sharedOllamaContext';

export interface ActorLike {clothes?:string|null;position?:string|null}
export const actorSubject=(a?:ActorLike|null)=>{
 const c=String(a?.clothes??'').trim().replace(/^(?:a|an|the)\s+/i,'');
 return c?`The person in the ${c}`:'The person';
};
/** One validated English sentence, or null. */
export function parseObservedAction(raw:string):string|null {
 let s='';
 try{s=String(JSON.parse(raw||'{}')?.sentence??'').replace(/\s+/g,' ').trim();}catch{return null;}
 if(s.length<12||s.length>220||!/^the\s+(?:\w+\s+){0,8}?(?:person|man|woman)\b/i.test(s))return null;
 if(/\b(?:photo|image|picture|frame|camera shot)\b/i.test(s))return null;
 if(!/[.!]$/.test(s))s+='.';
 return s;
}
export type ActionLlm=(prompt:string,imageB64:string,signal?:AbortSignal)=>Promise<string>;
const ollama:ActionLlm=async(prompt,imageB64,signal)=>{
 const url=(process.env.OLLAMA_URL||'http://127.0.0.1:11434').replace(/\/$/,'');
 const res=await fetch(url+'/api/generate',{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({model:process.env.VLM_MODEL,images:[imageB64],prompt,stream:false,think:false,format:'json',keep_alive:process.env.VLM_PHASE_KEEP_ALIVE??'2m',options:{temperature:0,num_predict:96,num_ctx:sharedOllamaContextLength()}}),
  signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000)});
 if(!res.ok)throw new Error('observed action HTTP '+res.status);
 return ((await res.json()) as {response?:string}).response||'{}';
};
export async function describeActorAction(image:string,actor:ActorLike|null|undefined,options:{signal?:AbortSignal;llm?:ActionLlm}={}):Promise<string|null> {
 const b64=image.match(/^data:image\/[^;]+;base64,(.+)$/)?.[1];if(!b64)return null;
 const subject=actorSubject(actor);
 const who=actor?.clothes?`the person in the ${String(actor.clothes).replace(/^(?:a|an|the)\s+/i,'')}${actor.position?` (${actor.position})`:''}`:'the main person in front';
 const prompt=`Look at this photo. In ONE short English sentence (max 18 words), say what ${who} is visibly doing right now: posture, where the hands are and what they hold, and which way the head faces. Describe only what is visible; no other people, no room, no intentions. Start with "${subject}". Return ONLY JSON: {"sentence":"..."}`;
 try{return parseObservedAction(await (options.llm??ollama)(prompt,b64,options.signal));}
 catch{options.signal?.throwIfAborted();return null;}
}

/** 「参照画像の人」 never reaches the output (2026-11-06, operator: 「OUTPUTのDescriptionに『参照画像の人』とは絶対載せないで。
 * 黒い服を着た女性とか参照画像の内容を文章にして」). Before planning, the operator's direction text has every reference-image
 * word replaced by a Japanese description of the person seen in that scene's reference image (clothes / hair from the
 * reference observation), e.g. 「参照画像の人に後ろからのぞき込まれる」 -> 「長い茶色の髪で黒いシャツを着た人に後ろからのぞき込まれる」.
 * The caption, the English action and the planner all read the replaced text. Local only (dictionary, else one short Ollama call). */
import {clothesJa} from './sceneExtras';
import {sharedOllamaContextLength} from './sharedOllamaContext';

export const REFERENCE_WORD=/参照(?:画像|写真|イメージ)(?:の中|に写っている|に写る|に映っている|に映る|の)?(?:人物|人|男性|女性|男の人|女の人|方)?/g;
export const NO_REFERENCE_LABEL='もう一人の人物';
const HAIR_JA:Record<string,string>={long:'長い',short:'短い','shoulder-length':'肩までの','medium-length':'中くらいの長さの',brown:'茶色の',black:'黒い',dark:'黒っぽい',blonde:'金色の',blond:'金色の',gray:'グレーの',grey:'グレーの',white:'白い',red:'赤い',curly:'巻いた',wavy:'ウェーブの',straight:'まっすぐな',hair:'髪'};
export interface ReferencePersonFacts {clothes?:string|null;hair?:string|null}

export function hairJa(hair:string|null|undefined):string|null {
 const words=String(hair??'').toLowerCase().replace(/[,.]/g,' ').split(/\s+/).filter(w=>w&&!['a','an','the','with'].includes(w));
 if(!words.length||words.at(-1)!=='hair')return null;
 const out:string[]=[];
 for(const w of words){const ja=HAIR_JA[w];if(!ja)return null;out.push(ja);}
 return out.join('');
}
/** Dictionary label, or null when a word is unknown (the caller may translate instead). */
export function referencePersonJa(p:ReferencePersonFacts|null|undefined):string|null {
 if(!p)return null;
 const c=clothesJa(p.clothes??undefined),h=hairJa(p.hair);
 if(c&&h)return `${h}で${c}を着た人`;
 if(c)return `${c}を着た人`;
 if(h)return `${h}の人`;
 return null;
}
export function replaceReferenceWords(text:string,label:string):string {
 return String(text).replace(REFERENCE_WORD,label);
}
export function hasReferenceWord(text:string|null|undefined):boolean {
 REFERENCE_WORD.lastIndex=0;const hit=REFERENCE_WORD.test(String(text??''));REFERENCE_WORD.lastIndex=0;return hit;
}

export type JaTranslator=(english:string,signal?:AbortSignal)=>Promise<string|null>;
const ollamaJa:JaTranslator=async(english,signal)=>{
 const url=(process.env.OLLAMA_URL||'http://127.0.0.1:11434').replace(/\/$/,'');
 const res=await fetch(url+'/api/generate',{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({model:process.env.VLM_MODEL||'gemma3:latest',stream:false,think:false,format:'json',keep_alive:process.env.VLM_PHASE_KEEP_ALIVE??'2m',
   prompt:`Translate this description of a person into ONE short natural Japanese noun phrase ending in 人 (e.g. 黒いシャツを着た人). Description: "${english}". Return ONLY JSON: {"ja":"..."}`,
   options:{temperature:0,num_predict:64,num_ctx:sharedOllamaContextLength()}}),
  signal:signal?AbortSignal.any([signal,AbortSignal.timeout(20000)]):AbortSignal.timeout(20000)});
 if(!res.ok)return null;
 const ja=JSON.parse(((await res.json()) as {response?:string}).response||'{}')?.ja;
 return typeof ja==='string'?ja.trim():null;
};
/** Label for the reference person of one scene: dictionary, else a short translation, else NO_REFERENCE_LABEL. Never empty. */
export async function referencePersonLabel(p:ReferencePersonFacts|null|undefined,options:{signal?:AbortSignal;translate?:JaTranslator}={}):Promise<string> {
 const dict=referencePersonJa(p);if(dict)return dict;
 const english=[p?.hair&&`with ${p.hair}`,p?.clothes&&`wearing ${p.clothes}`].filter(Boolean).join(', ');
 if(english){
  try{
   const ja=(await (options.translate??ollamaJa)(`a person ${english}`,options.signal))?.replace(/[。.\s]+$/,'')??'';
   if(/[぀-ヿ一-鿿]/.test(ja)&&!/[a-zA-Z]{3,}/.test(ja)&&!/参照/.test(ja)&&ja.length<=40)return /人$|人物$/.test(ja)?ja:`${ja}の人`;
  }catch{options.signal?.throwIfAborted();}
 }
 return NO_REFERENCE_LABEL;
}

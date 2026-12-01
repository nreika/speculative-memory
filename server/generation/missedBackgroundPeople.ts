/** Small background people the inspection did not list (2026-11-06, QA 16:13:41 C "power nap" and 16:33:39 / 16:36:03 A
 * "片手を振ってる"). The source had a main person in front and two small people walking in the background. The small VLM
 * listed only the main person in nearly every output, so the count gate rejected the scene again and again and the operator's
 * direction never appeared. Its own numbering is not reliable either: it called the main person "0" although two people
 * stood left of them, so per-index checks looked at the wrong person.
 * A person far in the background may well have walked away 30 s later; the person rule forbids adding strangers and drawing
 * someone twice, not a background passer-by leaving. So the count is accepted when
 *   - the inspection list is clean (no duplicate, no unmatched/added person),
 *   - it lists at least every MAIN person (not a small background person), and
 *   - the CPU person detector also finds at least that many people in the output.
 * Anything else keeps the rejection (a main person missing, a duplicate, an added person). No network/AI call. */
import {parseHeadBox} from './referenceCrop';
import type {PeopleIntegrity} from './peopleIntegrity';

/** Head-box height (0..1000 of the frame) of a background person still counted as small; any person under SMALL_HEAD_ANY. */
export const SMALL_BACKGROUND_HEAD=200;
export const SMALL_HEAD_ANY=100;
const BACKGROUND=/\b(?:background|back|rear|far|distant|behind)\b|奥/i;
const FRONT=/\b(?:front|foreground|near|close)\b|手前/i;
export interface PersonLike {position?:string|null;headBox?:unknown}

/** A background person counts as small when their box is at most this share of the largest person's box height
 * (16:45:12: standing people in the background had loose head boxes 17-22 % high next to a 41 % main person). */
export const SMALL_RELATIVE=0.6;
/** Per person: a small person in the background (head box known). Unknown size, a front position, or nobody bigger: main. */
export function smallBackgroundFlags(people:readonly PersonLike[]):boolean[] {
 const heights=people.map(p=>{const b=parseHeadBox(p.headBox);return b?b[3]-b[1]:null;});
 const tallest=Math.max(0,...heights.map(h=>h??0));
 return people.map((p,i)=>{
  const h=heights[i];if(h===null)return false;
  const pos=String(p.position??'');
  if(h<=SMALL_HEAD_ANY)return true;
  if(!BACKGROUND.test(pos)||FRONT.test(pos))return false;
  return h<=SMALL_BACKGROUND_HEAD||h<=tallest*SMALL_RELATIVE;
 });
}export type PeopleCounter=(image:string,signal?:AbortSignal)=>Promise<{count:number}>;
export interface MissedBackgroundResult {accepted:boolean;listed:number;main:number;small:number;detected?:number;why:string}

export async function judgeMissedBackgroundPeople(args:{outputToSource:readonly number[];people:readonly PersonLike[];expected:number;output:string;count:PeopleCounter;signal?:AbortSignal}):Promise<MissedBackgroundResult|null> {
 const list=args.outputToSource,n=args.expected;
 if(!Number.isInteger(n)||n<2||args.people.length!==n||list.length>=n)return null;
 if(list.some(i=>!Number.isInteger(i)||i<0||i>=n)||new Set(list).size!==list.length)return null;
 const small=smallBackgroundFlags(args.people).filter(Boolean).length,main=n-small;
 if(small===0)return null;
 const base={listed:list.length,main,small};
 if(list.length<main)return {...base,accepted:false,why:`listed ${list.length} of ${main} main people`};
 let detected:number;
 try{detected=(await args.count(args.output,args.signal)).count;}catch{return null;}
 if(!Number.isInteger(detected))return null;
 if(detected<main)return {...base,detected,accepted:false,why:`the person detector found ${detected} of ${main} main people`};
 return {...base,detected,accepted:true,why:`listed ${list.length} of ${n}; the ${n-list.length} not listed are small background people (may have walked away); detector ${detected} >= ${main} main`};
}
/** The verdict after the judgement: accepted -> ok with the reason; refused -> the original rejection with the reason added. */
export function applyMissedBackground(base:PeopleIntegrity,r:MissedBackgroundResult|null):PeopleIntegrity {
 if(!r)return base;
 return r.accepted?{...base,ok:true,reason:`Every main person appears once (${r.why})`}:{...base,reason:`${base.reason}; ${r.why}`};
}

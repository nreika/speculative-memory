/** Auto-realign before inspection (2026-11-06, capture camera-1793946983129-992afc3a: the person filled half the frame and the
 * image model re-composed to a normal portrait distance, gen_a scale 0.778 / dy -9.3 %, gen_b 0.789 / -10.6 %, both rejected
 * as framing_drift). A drift that is a clean global similarity (many inliers, little rotation, moderate zoom/shift) is warped
 * back towards the NOW framing (scripts/frame-align.py --realign: inverse transform reduced so the output alone covers the
 * frame, NOW resolution; since 16:30 no pixel comes from NOW, which left a visible seam),
 * re-measured, and published when it is then within FRAMING_LIMITS. Anything else is left for the normal framing_drift
 * rejection (retry / safe action / NOW fallback unchanged). CPU only; never calls a network/AI service. */
import {frameAligner,type FrameAlignResult,type FrameAlignOptions} from '../frameAlign';
import {framingDriftReason,FRAMING_LIMITS} from './combinedInspection';

/** Only these drifts are realigned: geometry trusted (inliers), near-zero rotation, zoom 0.6-1.4, shift within 25 %. */
export const REALIGN_LIMITS={minInliers:60,rotationDeg:2,minScale:0.6,maxScale:1.4,shift:0.25};
/** Realigned pixels taken from NOW (sub-pixel edges only). Over this, a seam shows: not realigned. */
export const MAX_FILLED_FROM_SOURCE=0.002;
export function realignable(r:FrameAlignResult,limits=REALIGN_LIMITS):boolean {
 return r.status==='aligned'&&(r.inliers??0)>=limits.minInliers&&typeof r.scale==='number'&&r.scale>=limits.minScale&&r.scale<=limits.maxScale
  &&Math.abs(r.rotationDeg??0)<=limits.rotationDeg&&Math.abs(r.dx??0)<=limits.shift&&Math.abs(r.dy??0)<=limits.shift;
}
/** MAIN note, e.g. "構図のずれを元の写真に合わせて補正（縮小 21%）". */
export function realignNote(r:FrameAlignResult):string {
 const parts:string[]=[],s=r.scale??1,pc=(v:number)=>Math.round(Math.abs(v)*100);
 if(pc(1-s)>=1)parts.push(`${s<1?'縮小':'拡大'} ${pc(1-s)}%`);
 if(pc(r.dy??0)>=2)parts.push(`上下 ${pc(r.dy!)}%`);
 if(pc(r.dx??0)>=2)parts.push(`左右 ${pc(r.dx!)}%`);
 return `構図のずれを元の写真に合わせて補正（${parts.join('・')||'微小'}）`;
}
const pick=(r:FrameAlignResult)=>({status:r.status,...(['scale','dx','dy','rotationDeg','inliers','edgeIou'] as const).reduce((o,k)=>typeof r[k]==='number'?{...o,[k]:r[k]}:o,{})});
export type FramingRealignOutcome=
 |{status:'realigned';image:string;before:FrameAlignResult;after:FrameAlignResult;drift:string;note:string}
 |{status:'failed';before:FrameAlignResult;after?:FrameAlignResult;drift:string;why:string}
 |{status:'not_needed';before:FrameAlignResult}
 |{status:'unavailable';before?:undefined};
/** Archive record (no image bytes). */
export const realignTrace=(o:FramingRealignOutcome)=>({status:o.status,...(o.before?{before:pick(o.before)}:{}),...('after' in o&&o.after?{after:pick(o.after)}:{}),...('drift' in o?{drift:o.drift}:{}),...('why' in o?{why:o.why}:{})});
const bytes=(dataUrl:string)=>{const m=/^data:image\/[^;]+;base64,(.+)$/s.exec(dataUrl);return m?Buffer.from(m[1].replace(/\s+/g,''),'base64'):null;};
/** source: the NOW frame the output must keep the framing of; candidate: the generated image (data URLs). */
export async function realignCandidate(source:string,candidate:string,options:FrameAlignOptions={},limits=FRAMING_LIMITS):Promise<FramingRealignOutcome>{
 const s=bytes(source),o=bytes(candidate);if(!s||!o)return {status:'unavailable'};
 let r;try{r=await frameAligner.realign(s,o,options);}catch{r=null;}
 if(!r)return {status:'unavailable'};
 const drift=framingDriftReason(r.before,limits);
 if(!drift)return {status:'not_needed',before:r.before};
 if(!realignable(r.before))return {status:'failed',before:r.before,drift,why:'not a realignable similarity (inliers / rotation / scale / shift out of range)'};
 // 2026-11-06 seam fix (QA 16:25:44 C): the realigned image must be made of output pixels only; any NOW fill showed a line.
 if((r.filledFromSource??0)>MAX_FILLED_FROM_SOURCE)return {status:'failed',before:r.before,after:r.after,drift,why:`would fill ${(r.filledFromSource!*100).toFixed(1)}% of the frame from NOW (visible seam)`};
 const still=framingDriftReason(r.after,limits);
 if(still)return {status:'failed',before:r.before,after:r.after,drift,why:`still outside after realign (${still})`};
 return {status:'realigned',image:'data:image/png;base64,'+r.image.toString('base64'),before:r.before,after:r.after,drift,note:realignNote(r.before)};
}

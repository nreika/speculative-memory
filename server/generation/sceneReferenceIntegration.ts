import {imageSize,headCropFor,parseHeadBox} from './referenceCrop';
import {createHash} from 'node:crypto';
import type {PersonInfo} from './peopleDescribe';
import {parseScenePersonReferences,type ObservedPersonReferences} from '../scenePersonReferenceAssets';
import {buildSceneReferenceCast,castImageBytes,composeSceneReferenceCastInstruction,type ScenePersonReference,type SourceIdentityImage,type SceneReferenceCast} from './sceneReferenceCast';
const sceneKeys=['gen_a','gen_b','gen_c'] as const;
export function validateSceneReferenceRequest(raw:unknown,options:{count:number;imageBackend:string;engine:string;mobile?:boolean;sceneModes?:Partial<Record<typeof sceneKeys[number],string>>}){
 const parsed=parseScenePersonReferences(raw);
 for(const key of sceneKeys){if(!parsed[key]?.length)continue;
  if(options.mobile||options.imageBackend!=='local'||options.engine!=='qwen21-turbo')throw Error('Additional person references require the production local Turbo engine');
  if(sceneKeys.indexOf(key)>=options.count)throw Error('Person reference scene is outside imageCount');
  if(options.sceneModes?.[key]==='asset_only')throw Error('Person references cannot be added in asset-only mode');
 }
 return parsed;
}
export interface SourceCastIdentityImage {imageDataUrl:string;sourceIndexes:number[];crop?:{x:number;y:number;width:number;height:number}}
/** Original portraits are never assigned to a person by their array slot alone. */
export function sourceCastIdentityImages(sourceImage:string,people:PersonInfo[],explicitPortraits:string[],size:{width:number;height:number}|null):SourceCastIdentityImage[]{
 if(explicitPortraits.length){
  if(people.length!==1)throw Error('Explicit original portraits require verified per-person bindings for a multi-person cast');
  return explicitPortraits.map(imageDataUrl=>({imageDataUrl,sourceIndexes:[0]}));
 }
 return size?people.flatMap((person,i)=>{const crop=usableHeadCrop(person.headBox,size);return crop?[{imageDataUrl:sourceImage,sourceIndexes:[i],crop}]:[];}):[];
}
/** A head box cut by the frame edge, or too small/flat to hold a face, is not an identity image:
 *  e.g. a 192x72 chin strip at the top edge was enlarged to 2048x768 and the added reference face
 *  was painted onto the original body. Such a person simply gets no identity crop. */
export const MIN_IDENTITY_CROP_PX=96;
export function usableHeadCrop(headBox:unknown,size:{width:number;height:number}){
 const box=parseHeadBox(headBox);if(!box)return undefined;
 const [x0,y0,x1,y1]=box,edge=8;
 if(x0<edge||y0<edge||x1>1000-edge||y1>1000-edge)return undefined;
 const crop=headCropFor(box,size.width,size.height);if(!crop)return undefined;
 const aspect=crop.width/crop.height;
 if(crop.width<MIN_IDENTITY_CROP_PX||crop.height<MIN_IDENTITY_CROP_PX||aspect<0.5||aspect>2)return undefined;
 return crop;
}
/** Same fixed camera at another time: a full frame with the source frame's aspect ratio. */
/** 2026-11-06 17:27-17:37 B (operator: 「これは構図がおかしい 机の位置に立ってるから」「これもNG」): a same-camera reference frame
 * was passed whole, and the image model copied the person's old spot (front centre, over the desk) whatever the prompt said.
 * The reference is now cropped to its people (head boxes widened to the body) and passed as an appearance-only reference, so the
 * action decides where the person goes. null when a head box is missing (the whole frame is used as before). */
export function referencePeopleCrop(ref:{width?:number;height?:number;people:ReadonlyArray<{headBox?:unknown}>}):{x:number;y:number;width:number;height:number}|null{
 const W=Number(ref.width),H=Number(ref.height);
 if(!(W>0&&H>0)||!ref.people.length)return null;
 const boxes=ref.people.map(p=>parseHeadBox(p.headBox));
 if(boxes.some(b=>!b))return null;
 let x0=1000,y0=1000,x1=0,y1=0;
 for(const b of boxes as [number,number,number,number][]){
  const hw=b[2]-b[0],hh=b[3]-b[1];
  // The describe step's "head box" is often already a body box (17:37 reference: 340,94-648,648, 55 % of the height).
  if(hh>200){x0=Math.min(x0,b[0]-0.25*hw);x1=Math.max(x1,b[2]+0.25*hw);y0=Math.min(y0,b[1]-0.1*hh);y1=Math.max(y1,b[3]+0.8*hh);}
  else{x0=Math.min(x0,b[0]-1.3*hw);x1=Math.max(x1,b[2]+1.3*hw);y0=Math.min(y0,b[1]-0.3*hh);y1=Math.max(y1,b[3]+5*hh);}
 }
 const px=(v:number,size:number)=>Math.round(Math.min(1000,Math.max(0,v))*size/1000);
 const r={x:px(x0,W),y:px(y0,H),width:px(x1,W)-px(x0,W),height:px(y1,H)-px(y0,H)};
 // A crop that keeps most of the frame still shows the old spot: use it only when it removes a real part of the room.
 if(r.width<16||r.height<16||r.width*r.height>0.6*W*H)return null;
 return r;
}
export function referencePlacement(ref:{width?:number;height?:number},source:{width:number;height:number}|null):'same-camera'|'appearance-only'{
 const w=Number(ref.width),h=Number(ref.height);
 if(!source||!(w>0&&h>0))return 'appearance-only';
 return Math.abs(w/h-source.width/source.height)<=0.01*(source.width/source.height)&&w>=source.width*0.5?'same-camera':'appearance-only';
}
export interface SceneReferenceArchiveMetadata {
 schema:1;originalSourceCount:number;expectedInventoryCount:number;
 allowedInventory:SceneReferenceCast['allowedInventory'];imageBindings:SceneReferenceCast['imageBindings'];
 references:Array<{contentId:string;sha256:string;peopleCount:number}>;
}
/** Explicit image-free exit whitelist. Never spread a resolved private reference into the archive. */
export function sceneReferenceArchiveMetadata(value:SceneReferenceArchiveMetadata):SceneReferenceArchiveMetadata {
 return {schema:1,originalSourceCount:value.originalSourceCount,expectedInventoryCount:value.expectedInventoryCount,
  allowedInventory:value.allowedInventory.map(p=>({id:p.id,origin:p.origin,personIndex:p.personIndex,imageNumber:p.imageNumber,...(p.contentId?{contentId:p.contentId}:{}),...(p.sha256?{sha256:p.sha256}:{})})),
  imageBindings:value.imageBindings.map(p=>({imageNumber:p.imageNumber,role:p.role,...(p.contentId?{contentId:p.contentId}:{}),...(p.sourceIndexes?{sourceIndexes:[...p.sourceIndexes]}:{})})),
  references:value.references.map(p=>({contentId:p.contentId,sha256:p.sha256,peopleCount:p.peopleCount}))};
}
/** Read-only source facts stay original-only. Cast permission and identity slots are scene-local. */
export function buildSceneReferenceInputs(args:{sourceImage:string;sourcePeople:PersonInfo[];sourceOk:boolean;references:NonNullable<ObservedPersonReferences['gen_a']>;identityImages:SourceCastIdentityImage[];predictionPrompt:string}){
 if(!args.references.length)return undefined;
 if(!args.sourceOk)throw Error('Original source person observation is unknown');
 if(1+args.identityImages.length+args.references.length>16)throw Error('Source, original identities and added references exceed sixteen image inputs');
 const originalSha=createHash('sha256').update(castImageBytes(args.sourceImage)).digest('hex');
 if(args.references.some(ref=>ref.sha256===originalSha))throw Error('Additional reference duplicates the source frame');
 const sourceIdentityImages:SourceIdentityImage[]=args.identityImages.map((p,i)=>({imageNumber:i+2,sourceIndexes:[...p.sourceIndexes]}));
 const sourceSize=imageSize(castImageBytes(args.sourceImage));
 // Same-camera frames are cropped to their people (referencePeopleCrop) so the old spot in the room is not copied.
 const peopleCrops=args.references.map(ref=>referencePlacement(ref as {width?:number;height?:number},sourceSize)==='same-camera'?referencePeopleCrop(ref as {width?:number;height?:number;people:PersonInfo[]}):null);
 const references:ScenePersonReference[]=args.references.map((ref,i)=>({contentId:ref.contentId,sha256:ref.sha256,imageDataUrl:ref.imageDataUrl,people:ref.people,imageNumber:2+args.identityImages.length+i,placement:peopleCrops[i]?'appearance-only':referencePlacement(ref as {width?:number;height?:number},sourceSize)}));
 const cast=buildSceneReferenceCast(args.sourcePeople,references,sourceIdentityImages);
 const instruction=composeSceneReferenceCastInstruction({sourcePeople:args.sourcePeople,references,sourceIdentityImages,predictionPrompt:args.predictionPrompt});
 const fullRect=(size:{width:number;height:number}|null)=>{if(!size||![size.width,size.height].every(n=>Number.isSafeInteger(n)&&n>0&&n<=16384)||size.width*size.height>32*1024*1024)throw Error('Reference dimensions unknown; cannot create full-image crop');return {x:0,y:0,width:size.width,height:size.height};};
 // Existing face/hair crops stay untouched. Explicit whole-photo identities need measured PNG/JPEG size.
 // Additional references use the image decoder's pinned dimensions, including validated WebP.
 const crops=[...args.identityImages.map(p=>p.crop??fullRect(imageSize(castImageBytes(p.imageDataUrl)))),...args.references.map((ref,i)=>peopleCrops[i]??fullRect(ref))];
 return {cast,instruction,references,sourceIdentityImages,
  referenceImages:[...args.identityImages.map(p=>p.imageDataUrl),...references.map(p=>p.imageDataUrl)],
  referenceCrops:crops,
  metadata:sceneReferenceArchiveMetadata({schema:1,originalSourceCount:cast.originalSourceCount,expectedInventoryCount:cast.expectedSceneTotal,allowedInventory:cast.allowedInventory,imageBindings:cast.imageBindings,references:references.map(p=>({contentId:p.contentId,sha256:p.sha256,peopleCount:p.people.length}))})};
}

import {classifySingleActorCountAmbiguity,extraPeopleVerdict,findNestedPartDetections,type Detection} from './lightPeopleDetector';
import type {PeopleIntegrity} from './peopleIntegrity';

/** An overlapping part is uncertain evidence, never a corrected/certified count.
 * Reuse the existing inventory once; unknown, duplicates and missing people still fail.
 */
export async function inspectCountedImage(options:{
 detection:Detection;expectedPeople:number;sourceActors?:Array<{box:[number,number,number,number]}>;
 /** Detector's own count on NOW (+ added people) when larger than expectedPeople (crowds beyond the 4-person description). */
 detectorExpected?:number;
 allowPartOverlap:boolean;inspect:()=>Promise<PeopleIntegrity>;
}){
 const {detection,expectedPeople}=options;
 const limit=Math.max(expectedPeople,options.detectorExpected??0);
 const overlap=options.allowPartOverlap&&options.sourceActors
  ?classifySingleActorCountAmbiguity(detection,expectedPeople,options.sourceActors):null;
 const extra=extraPeopleVerdict(detection,limit);
 // Weak upper-body boxes nested in a stronger person box are one person split in two, not an extra person.
 // Only when removing them brings the count within the expectation is the veto deferred to the inventory inspection.
 const nested=extra&&!overlap?findNestedPartDetections(detection):[];
 const nestedExplains=nested.length>0&&detection.count-nested.length<=limit;
 if(extra&&!overlap&&!nestedExplains)return extra;
 // This is the same mandatory identity/caption call used on ordinary successful images.
 const verdict=await options.inspect();
 const strict=verdict.ok===true&&verdict.sourceCount===1&&Array.isArray(verdict.outputToSource)&&verdict.outputToSource.length===1&&verdict.outputToSource[0]===0;
 const checked=overlap&&!strict?{...verdict,ok:verdict.ok===null?null:false,reason:verdict.reason||'Single-person inventory could not be confirmed'}:verdict;
 return {...checked,detector:{count:detection.count,inferenceMs:detection.inferenceMs,elapsedMs:detection.elapsedMs,
  ...(overlap?{rawCountUnchanged:true,countAmbiguity:overlap,vetoDeferredToExistingInventory:true}:{} ),
  ...(nestedExplains?{rawCountUnchanged:true,nestedPartBoxes:nested,vetoDeferredToExistingInventory:true}:{} )}};
}

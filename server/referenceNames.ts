/** CSV ref_image rows name a saved REFERENCE CUTOUT (its upload caption is "<name>.png"); the newest upload with that name wins. */
export interface NamedUpload {id:string;caption:string;imageUrl?:string}
// A name never carries an image extension (in a CSV, "x.png" / "x.jpg" means a file next to the CSV).
const bare=(value:string)=>value.normalize('NFC').trim().replace(/\.(png|jpe?g)$/i,'');
const key=(value:string)=>bare(value).toLowerCase();
/** Same rule as scenario_engine.reference_names: 1-60 characters, no | / \ : * ? " < > or control characters. */
const csvName=(caption:string)=>{const name=bare(caption);return name&&name.length<=60&&!/[|\\/:*?"<>\u0000-\u001f\u007f]/.test(name)&&name!=='.'&&name!=='..'?name:null;};
export function resolveReferenceNames(uploads:readonly NamedUpload[],names:readonly string[]):{ids:string[];missing:string[]}{
 const newest=new Map<string,string>();
 for(const upload of uploads)if(typeof upload?.caption==='string'&&typeof upload.id==='string')newest.set(key(upload.caption),upload.id.toLowerCase()); // registry order = upload order
 const ids:string[]=[],missing:string[]=[];
 for(const name of names){const id=newest.get(key(name));if(id){if(!ids.includes(id))ids.push(id);}else missing.push(name);}
 return {ids,missing};
}
/** The names a CSV can use, newest first, one row per name (the upload resolveReferenceNames would pick). */
export function referenceNameList(uploads:readonly NamedUpload[]):{name:string;id:string;imageUrl:string|null;versions:number}[]{
 const rows=new Map<string,{name:string;id:string;imageUrl:string|null;versions:number}>();
 for(const upload of [...uploads].reverse()){
  if(typeof upload?.caption!=='string'||typeof upload.id!=='string')continue;const name=csvName(upload.caption);if(!name)continue;
  const row=rows.get(key(name));if(row)row.versions++;else rows.set(key(name),{name,id:upload.id.toLowerCase(),imageUrl:typeof upload.imageUrl==='string'?upload.imageUrl:null,versions:1});
 }
 return [...rows.values()];
}

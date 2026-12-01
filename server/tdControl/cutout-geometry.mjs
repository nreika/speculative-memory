// Pen-tool cutout geometry for MAIN's reference cutout (pure functions; the browser draws, node:test checks).
// Points are in image pixels: [{x,y}, ...] in drawing order; the path is closed automatically.

export const CUTOUT_MIN_PX=32;      // smaller loops are treated as a stray click
export const CUTOUT_MAX_PX=1280;    // the reference pipeline pins a 1280 px copy anyway
export const CUTOUT_PAD_PX=8;       // a little context around the outline
export const CUTOUT_BACKGROUND='#808080'; // neutral grey outside the outline (no alpha: Ollama/ComfyUI treat alpha inconsistently)

/** Drops points closer than minStep to the previous kept point (pointer events are dense). */
export function thinPoints(points,minStep=2){
  const out=[];
  for(const p of points){
    if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.y))continue;
    const last=out.at(-1);
    if(!last||Math.hypot(p.x-last.x,p.y-last.y)>=minStep)out.push({x:p.x,y:p.y});
  }
  return out;
}

/** Absolute area of the closed polygon (shoelace). */
export function polygonArea(points){
  let sum=0;
  for(let i=0;i<points.length;i++){const a=points[i],b=points[(i+1)%points.length];sum+=a.x*b.y-b.x*a.y;}
  return Math.abs(sum)/2;
}

/**
 * Crop rectangle (integer pixels, clamped to the image) around the outline plus padding,
 * and the scale that keeps the longest side within CUTOUT_MAX_PX.
 * Returns null when the outline is too small or not a loop.
 */
export function cutoutRect(points,imageWidth,imageHeight,pad=CUTOUT_PAD_PX){
  const pts=thinPoints(points);
  if(pts.length<3||!(imageWidth>0)||!(imageHeight>0))return null;
  const xs=pts.map(p=>p.x),ys=pts.map(p=>p.y);
  const x0=Math.max(0,Math.floor(Math.min(...xs)-pad)),y0=Math.max(0,Math.floor(Math.min(...ys)-pad));
  const x1=Math.min(imageWidth,Math.ceil(Math.max(...xs)+pad)),y1=Math.min(imageHeight,Math.ceil(Math.max(...ys)+pad));
  const width=x1-x0,height=y1-y0;
  if(width<CUTOUT_MIN_PX||height<CUTOUT_MIN_PX||polygonArea(pts)<CUTOUT_MIN_PX*CUTOUT_MIN_PX/2)return null;
  const scale=Math.min(1,CUTOUT_MAX_PX/Math.max(width,height));
  return {x:x0,y:y0,width,height,scale,outWidth:Math.max(1,Math.round(width*scale)),outHeight:Math.max(1,Math.round(height*scale)),points:pts};
}

/** Maps a pointer position on the displayed element to image pixels (object-fit: contain letterboxing included). */
export function toImagePoint(clientX,clientY,box,imageWidth,imageHeight){
  const scale=Math.min(box.width/imageWidth,box.height/imageHeight);
  const offX=(box.width-imageWidth*scale)/2,offY=(box.height-imageHeight*scale)/2;
  const x=(clientX-box.left-offX)/scale,y=(clientY-box.top-offY)/scale;
  return {x:Math.min(imageWidth,Math.max(0,x)),y:Math.min(imageHeight,Math.max(0,y))};
}

/**
 * Name a cutout is saved and referenced by (CSV ref_image rows use it).
 * 1..60 characters, no | (CSV list separator), no path characters, no control characters.
 */
export function cutoutName(raw){
  const name=String(raw??'').normalize('NFC').trim().replace(/\.(png|jpe?g)$/i,'');
  if(!name||name.length>60)return null;
  if(/[|\\/:*?"<>\u0000-\u001f\u007f]/.test(name)||name==='.'||name==='..')return null;
  return name;
}

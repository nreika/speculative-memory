// MAIN "REFERENCE CUTOUT": grab a still (second laptop camera, phone, or current input), draw around a person with the pen,
// save the inside as a named reference image (same private store as "+ Person image"), optionally add it to a scene.
// The saved name is what CSV ref_image / ref_image_once rows use.
import {cutoutRect,toImagePoint,cutoutName,CUTOUT_BACKGROUND} from './cutout-geometry.mjs';

const $=id=>document.getElementById(id);
const panel=$('cutout-panel');
if(panel)init();

function init(){
  const canvas=$('cutout-canvas'),ctx=canvas.getContext('2d'),source=$('cutout-source'),status=$('cutout-status');
  let image=null,points=[],drawing=false,busy=false;
  const say=(text,error=false)=>{status.textContent=text;status.classList.toggle('error-text',error);};
  const dialog=$('cutout-dialog');
  $('cutout-open').onclick=()=>{if(!dialog.open){dialog.showModal();void loadList();}};
  $('cutout-refresh').onclick=()=>void loadList();
  $('cutout-close').onclick=()=>dialog.close();
  try{const saved=localStorage.getItem('cutout-source');if(saved&&[...source.options].some(o=>o.value===saved))source.value=saved;}catch{}
  source.onchange=()=>{try{localStorage.setItem('cutout-source',source.value);}catch{}};

  function redraw(){
    if(!image){canvas.width=640;canvas.height=360;ctx.fillStyle='#1b1f22';ctx.fillRect(0,0,640,360);return;}
    ctx.drawImage(image,0,0);
    if(points.length<2)return;
    const line=Math.max(2,image.naturalWidth/320);
    ctx.save();ctx.beginPath();ctx.moveTo(points[0].x,points[0].y);for(const p of points.slice(1))ctx.lineTo(p.x,p.y);
    if(!drawing){ctx.closePath();ctx.fillStyle='rgba(80,180,255,0.18)';ctx.fill();}
    ctx.lineWidth=line;ctx.strokeStyle='#4fb4ff';ctx.setLineDash(drawing?[]:[line*3,line*2]);ctx.stroke();ctx.restore();
  }
  redraw();

  async function post(url,body){
    const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-Control-Request':'1'},body:JSON.stringify(body),cache:'no-store'});
    let data={};try{data=await response.json();}catch{}
    if(!response.ok)throw Error(data.error||`Request failed (${response.status})`);
    return data;
  }

  /**
   * Every imported image is a ref_image name (cutouts, "+ Person image", Mapping imports). The server lists them with the
   * same rule the CSV lookup uses: newest first, one row per name (the upload a ref_image row would pick).
   */
  async function loadList(){
    const list=$('cutout-list'),info=$('cutout-list-status');info.textContent='Loading…';
    try{
      const response=await fetch('/api/td-control/reference-names',{cache:'no-store'});let data={};try{data=await response.json();}catch{}
      if(!response.ok)throw Error(data.error||`Request failed (${response.status})`);
      const rows=(data.items||[]).map(row=>({name:row.name,versions:row.versions,item:{id:row.id,imageUrl:row.imageUrl,label:row.name}}));
      list.replaceChildren(...rows.map(({name,versions,item})=>{
        const card=document.createElement('div');card.className='cutout-item';
        const img=document.createElement('img');img.loading='lazy';img.alt=name;if(typeof item.imageUrl==='string'&&item.imageUrl.startsWith('/captures/browser-output-assets/'))img.src=item.imageUrl;
        const label=document.createElement('span');label.className='name';label.textContent=name+(versions>1?` (${versions} saved, newest used)`:'');label.title=name;
        const actions=document.createElement('div');actions.className='item-actions';
        const copy=document.createElement('button');copy.type='button';copy.textContent='Copy name';copy.title='Copy the name for a CSV ref_image row';
        copy.onclick=async()=>{try{await navigator.clipboard.writeText(name);say(`Copied "${name}" · CSV: ref_image,<A|B|C>,${name}`);}catch{say('Copy failed; select the name and copy it',true);}};
        const use=document.createElement('button');use.type='button';use.textContent='Add';use.title='Add to the scene chosen in "Add to scene"';
        use.onclick=()=>{const target=$('cutout-target').value;if(!target)return say('Choose a scene in the list next to Save cutout first',true);const [scene,kind]=target.split(':');
          try{if(!window.smReferences)throw Error('scene fields are not ready');window.smReferences.add(scene,kind,item);say(`Added "${name}" to ${scene.toUpperCase()} (${kind==='oneShot'?'one shot':'continuous'})`);}catch(error){say(error.message,true);}};
        actions.append(copy,use);card.append(img,label,actions);return card;}));
      info.textContent=rows.length?`${rows.length} names usable in CSV ref_image (newest first)`:'No saved references yet';
    }catch(error){info.textContent=error.message;}
  }

  $('cutout-grab').onclick=async()=>{
    if(busy)return;busy=true;say('Grabbing…');
    try{
      const [kind,index]=source.value.split(':');
      const data=await post('/api/td-control/reference-frame',kind==='aux'?{source:'aux',cameraIndex:Number(index)}:{source:kind});
      const img=new Image();
      await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(Error('The frame could not be decoded'));img.src=data.dataUrl;});
      image=img;points=[];canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;redraw();
      const at=data.capturedAt?new Date(data.capturedAt).toLocaleTimeString():'';
      say(`${source.selectedOptions[0].textContent} · ${at}${data.stale?' · old frame':''} · draw around the person`);
    }catch(error){say(error.message,true);}
    finally{busy=false;}
  };
  $('cutout-clear').onclick=()=>{points=[];redraw();if(image)say('Draw around the person');};

  canvas.addEventListener('pointerdown',event=>{
    if(!image||busy)return;event.preventDefault();canvas.setPointerCapture(event.pointerId);drawing=true;
    points=[toImagePoint(event.clientX,event.clientY,canvas.getBoundingClientRect(),image.naturalWidth,image.naturalHeight)];redraw();
  });
  canvas.addEventListener('pointermove',event=>{
    if(!drawing)return;
    const merged=event.getCoalescedEvents?.();// may be empty (untrusted events, some browsers): then use the event itself
    for(const e of merged?.length?merged:[event])points.push(toImagePoint(e.clientX,e.clientY,canvas.getBoundingClientRect(),image.naturalWidth,image.naturalHeight));
    redraw();
  });
  const finish=()=>{if(!drawing)return;drawing=false;redraw();say(cutoutRect(points,image.naturalWidth,image.naturalHeight)?'Name it and save':'The outline is too small; draw a larger loop',!cutoutRect(points,image.naturalWidth,image.naturalHeight));};
  canvas.addEventListener('pointerup',finish);canvas.addEventListener('pointercancel',finish);

  $('cutout-save').onclick=async()=>{
    if(busy)return;
    if(!image)return say('Grab a frame first',true);
    const rect=cutoutRect(points,image.naturalWidth,image.naturalHeight);if(!rect)return say('Draw around the person first',true);
    const name=cutoutName($('cutout-name').value);if(!name)return say('Name: 1-60 characters, no | / \\ : * ? " < >',true);
    busy=true;say('Saving…');
    try{
      const out=document.createElement('canvas');out.width=rect.outWidth;out.height=rect.outHeight;
      const o=out.getContext('2d');o.fillStyle=CUTOUT_BACKGROUND;o.fillRect(0,0,out.width,out.height);
      o.save();o.scale(rect.scale,rect.scale);o.translate(-rect.x,-rect.y);
      o.beginPath();o.moveTo(rect.points[0].x,rect.points[0].y);for(const p of rect.points.slice(1))o.lineTo(p.x,p.y);o.closePath();o.clip();
      o.drawImage(image,0,0);o.restore();
      const imageDataUrl=out.toDataURL('image/png');
      const data=await post('/api/browser-outputs/assets',{filename:name+'.png',imageDataUrl});
      const item=data.item||data;if(typeof item.id!=='string')throw Error('The image upload did not return an ID');
      const preview=$('cutout-preview');preview.src=imageDataUrl;preview.hidden=false;
      const target=$('cutout-target').value;let added='';
      if(target){const [scene,kind]=target.split(':');
        try{if(!window.smReferences)throw Error('scene fields are not ready');window.smReferences.add(scene,kind,item);added=` · added to ${scene.toUpperCase()} (${kind==='oneShot'?'one shot':'continuous'})`;}
        catch(error){added=` · not added to ${scene.toUpperCase()}: ${error.message}`;}}
      say(`Saved "${name}"${added} · CSV: ref_image,<A|B|C>,${name}`);void loadList();
    }catch(error){say(error.message,true);}
    finally{busy=false;}
  };
}

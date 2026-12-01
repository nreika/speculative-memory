import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {frameAligner,type FrameAlignResult} from '../frameAlign';
import {defaultHandPython} from '../handCount';
import {realignCandidate,realignable,realignNote} from './framingRealign';
import {withFraming,framingDriftReason} from './combinedInspection';
import {generateUniquePeople} from './peopleIntegrity';

const aligned=(o:Partial<FrameAlignResult>={}):FrameAlignResult=>({status:'aligned',scale:1,dx:0,dy:0,rotationDeg:0,inliers:1500,edgeIou:.8,...o});
const NOW='data:image/png;base64,'+Buffer.from('NOW').toString('base64');
const GEN='data:image/png;base64,'+Buffer.from('GENERATED').toString('base64');
const REALIGNED=Buffer.from('REALIGNED');
const drift=aligned({scale:.778,dx:-.023,dy:-.093,rotationDeg:-.35,inliers:730});

test('realignable: only a clean similarity within inliers / rotation / scale / shift ranges',()=>{
 assert.equal(realignable(drift),true);
 for(const bad of [aligned({scale:.78,inliers:40}),aligned({scale:.78,rotationDeg:2.5}),aligned({scale:.55}),aligned({scale:1.45}),aligned({dy:.3}),aligned({dx:-.26}),{status:'no-alignment',edgeIou:.2,inliers:0} as FrameAlignResult])assert.equal(realignable(bad),false);
 assert.equal(realignNote(aligned({scale:.789,dy:-.106})),'構図のずれを元の写真に合わせて補正（縮小 21%・上下 11%）');
 assert.equal(realignNote(aligned({scale:.79})),'構図のずれを元の写真に合わせて補正（縮小 21%）');
});

test('framing limits: zoom 0.04 (2026-11-12) / rotation 2 deg stay strict; a pure shift up to 20 % passes (operator 16:58)',()=>{
 for(const d of [aligned({scale:.93}),aligned({scale:.947}),aligned({dx:.21}),aligned({dy:-.205}),aligned({rotationDeg:2.5})])assert.ok(framingDriftReason(d));
 for(const ok of [aligned({scale:.965}),aligned({dy:.035}),aligned({dy:-.108}),aligned({dy:-.188}),aligned({dx:.15}),aligned({rotationDeg:1.5})])assert.equal(framingDriftReason(ok),null);
});

test('realignCandidate: realigned when the re-measure is within limits; failed when not; untouched without drift',async t=>{
 const use=(before:FrameAlignResult,after:FrameAlignResult|null)=>{t.mock.restoreAll();t.mock.method(frameAligner,'realign',async()=>after?{before,after,image:REALIGNED}:null);};
 use(drift,aligned({scale:.9994,dx:-.0001,dy:-.0007}));
 let o=await realignCandidate(NOW,GEN);
 assert.equal(o.status,'realigned');
 if(o.status==='realigned'){assert.equal(Buffer.from(o.image.split(',')[1],'base64').toString(),'REALIGNED');assert.match(o.note,/縮小 22%/);}
 use(drift,aligned({scale:.9}));assert.equal((await realignCandidate(NOW,GEN)).status,'failed');
 use(aligned({scale:.7,rotationDeg:5}),aligned());assert.equal((await realignCandidate(NOW,GEN)).status,'failed');// rotation too large
 use(aligned({scale:.99}),aligned());assert.equal((await realignCandidate(NOW,GEN)).status,'not_needed');
 use(drift,null);assert.equal((await realignCandidate(NOW,GEN)).status,'unavailable');
});

/** Inspection flow as wired in server.ts: realign hook -> inspect (framing re-measured on the image it receives). */
const flow=async(afterRealign:FrameAlignResult)=>{
 const inspected:string[]=[],rejected:string[]=[];
 const r=await generateUniquePeople({
  generate:async()=>GEN,maxAttempts:1,onExhausted:'skip',
  realign:async c=>{const o=await realignCandidate(NOW,c);return o.status==='realigned'?o.image:null;},
  inspect:async img=>{inspected.push(img);return withFraming({ok:true as boolean|null,sourceCount:1,outputToSource:[0],reason:'ok'},img===GEN?drift:afterRealign);},
  rejected:img=>{rejected.push(img);},
 });
 return {r,inspected,rejected};
};
test('inspection flow: accepted after realign (realigned image inspected and published)',async t=>{
 t.mock.method(frameAligner,'realign',async()=>({before:drift,after:aligned({scale:1.0005,dy:.001}),image:REALIGNED}));
 const {r,inspected,rejected}=await flow(aligned({scale:1.0005,dy:.001}));
 assert.ok(!('defect' in r));assert.equal(rejected.length,0);
 assert.notEqual(inspected[0],GEN);assert.equal(r.image,inspected[0]);
 assert.equal(Buffer.from(r.image!.split(',')[1],'base64').toString(),'REALIGNED');
});
test('inspection flow: realign fails -> original inspected and rejected as framing_drift (fallbacks unchanged)',async t=>{
 t.mock.method(frameAligner,'realign',async()=>({before:drift,after:aligned({scale:.88}),image:REALIGNED}));
 const {r,inspected,rejected}=await flow(aligned({scale:.88}));
 assert.ok('defect' in r);assert.equal((r as {defect:string}).defect,'framing_drift');
 assert.deepEqual(inspected,[GEN]);assert.deepEqual(rejected,[GEN]);
});

const SYNTH=[
 'import cv2,numpy as np,sys,base64,json',
 'rng=np.random.default_rng(7);w,h=1280,720',
 'src=cv2.resize((rng.random((h//8,w//8,3))*255).astype(np.uint8),(w,h),interpolation=cv2.INTER_NEAREST)',
 'for i in range(400):',
 ' x,y=int(rng.integers(0,w)),int(rng.integers(0,h));cv2.rectangle(src,(x,y),(x+int(rng.integers(8,60)),y+int(rng.integers(8,60))),tuple(int(v) for v in rng.integers(0,255,3)),-1)',
 's=0.78;M=np.float64([[s,0,(1-s)*w/2+40],[0,s,(1-s)*h/2-65]])',
 'out=cv2.warpAffine(src,M,(w,h),borderMode=cv2.BORDER_REFLECT)',
 'enc=lambda im:base64.b64encode(cv2.imencode(".png",im)[1].tobytes()).decode()',
 'sys.stdout.write(json.dumps({"source":enc(src),"output":enc(out),"M":M.tolist()}))',
].join('\n');
test('frame-align.py --realign: synthetic frame scaled 0.78 + shifted is mapped back within 1 px',{timeout:60000},t=>{
 const py=defaultHandPython();
 if(!path.isAbsolute(py)||!fs.existsSync(py))return t.skip('python unavailable');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'realign-test-'));
 try{
  // Textured 1280x720 source; output = source scaled 0.78 about the centre and shifted (+40, -65) px (M: source -> output).
  const g=spawnSync(py,['-I','-c',SYNTH],{maxBuffer:1<<28});
  if(g.status!==0)return t.skip('cv2 unavailable');
  const q=JSON.parse(String(g.stdout));
  const outFile=path.join(dir,'aligned.png');
  const r=spawnSync(py,['-I',path.resolve('scripts/frame-align.py'),'--realign',outFile],{input:JSON.stringify({source:q.source,output:q.output}),maxBuffer:1<<26});
  const res=JSON.parse(String(r.stdout));
  assert.equal(res.status,'aligned');assert.ok(res.realign?.written);assert.ok(fs.existsSync(outFile));
  assert.equal(res.realign.width,1280);assert.equal(res.realign.height,720);
  // Estimated vs true transform: corners and centre land within 1 px.
  const F:number[][]=res.realign.transform,M:number[][]=q.M;
  for(const [x,y] of [[0,0],[1279,0],[0,719],[1279,719],[640,360]]){
   const d=Math.hypot(F[0][0]*x+F[0][1]*y+F[0][2]-(M[0][0]*x+M[0][1]*y+M[0][2]),F[1][0]*x+F[1][1]*y+F[1][2]-(M[1][0]*x+M[1][1]*y+M[1][2]));
   assert.ok(d<1,`corner (${x},${y}) off by ${d.toFixed(2)} px`);
  }
  // Re-measured realigned image: scale ~1 and the residual shift under 1 px.
  const a=res.realign.after;
  assert.ok(Math.abs(a.scale-1)<0.005,`scale ${a.scale}`);
  assert.ok(Math.abs(a.dx)*1280<1&&Math.abs(a.dy)*720<1,`dx ${a.dx} dy ${a.dy}`);
  // A zoomed-out output covers the whole source frame after the inverse warp (nothing to fill from the source).
  assert.equal(res.realign.filledFromSource,0);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

// 2026-11-06 seam fix (QA 16:25:44 C: a line at the top and a cut head on the left of a published image). A zoomed-in or
// shifted output cannot be warped all the way back without filling borders; those borders are no longer filled from NOW.
test('realignCandidate: a realign that would fill borders from NOW is refused (seam)',async t=>{
 t.mock.method(frameAligner,'realign',async()=>({before:aligned({scale:1.095,dy:-.042}),after:aligned({scale:1.0001}),image:REALIGNED,filledFromSource:0.18}));
 const o=await realignCandidate(NOW,GEN);
 assert.equal(o.status,'failed');if(o.status==='failed')assert.match(o.why,/18\.0% of the frame from NOW/);
 t.mock.restoreAll();
 t.mock.method(frameAligner,'realign',async()=>({before:drift,after:aligned({scale:1.0001}),image:REALIGNED,filledFromSource:0}));
 assert.equal((await realignCandidate(NOW,GEN)).status,'realigned');
});
const SYNTH_IN=SYNTH.replace("s=0.78;M=np.float64([[s,0,(1-s)*w/2+40],[0,s,(1-s)*h/2-65]])","s=1.10;M=np.float64([[s,0,(1-s)*w/2],[0,s,(1-s)*h/2-30]])");
test('frame-align.py --realign: a zoomed-in output is made of output pixels only (no NOW fill), and the residual zoom stays measured',{timeout:60000},t=>{
 const py=defaultHandPython();
 if(!path.isAbsolute(py)||!fs.existsSync(py))return t.skip('python unavailable');
 assert.notEqual(SYNTH_IN,SYNTH);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'realign-test-'));
 try{
  const g=spawnSync(py,['-I','-c',SYNTH_IN],{maxBuffer:1<<28});
  if(g.status!==0)return t.skip('cv2 unavailable');
  const q=JSON.parse(String(g.stdout));
  const outFile=path.join(dir,'aligned.png');
  const r=spawnSync(py,['-I',path.resolve('scripts/frame-align.py'),'--realign',outFile],{input:JSON.stringify({source:q.source,output:q.output}),maxBuffer:1<<26});
  const res=JSON.parse(String(r.stdout));
  assert.equal(res.status,'aligned');assert.ok(res.realign?.written);
  assert.equal(res.realign.filledFromSource,0);
  // The covering box needs zoom <= 1/1.10: the published framing keeps ~1.10, so the normal framing_drift path decides.
  assert.ok(res.realign.fitZoom<=1/1.1+0.005,`fitZoom ${res.realign.fitZoom}`);
  assert.ok(framingDriftReason(res.realign.after),'residual zoom must still be reported as drift');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

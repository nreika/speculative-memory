import test from 'node:test';
import assert from 'node:assert/strict';
import {createOperatorScenario,type OperatorPlan} from './operatorScenario';
const plan:OperatorPlan={version:1,id:'SCN-001',durationSec:180,loop:false,cues:[{id:'layout0',atSec:0,layout:['display_a','display_b','display_c','display_now']},{id:'p',atSec:5,prompts:{gen_a:'raise hand'}},{id:'g1',atSec:8,generate:true},{id:'layout75',atSec:75,layout:['display_b','display_now','display_a','display_c']},{id:'one',atSec:85,oneShot:{gen_b:'stand'}},{id:'g2',atSec:100,generate:true}]};
test('live play keeps clock responsive, generates twice and restores layout on Stop',async()=>{
 let clock=0;const layouts:any[]=[],calls:any[]=[];const s=createOperatorScenario({now:()=>clock,setLayout:x=>{layouts.push(x);},generate:async r=>{calls.push({r,snapshot:s.snapshot()});return {captureId:'c'+calls.length};}});
 s.load(plan,'SCN-001.csv');await s.play(false,['NOW','C','A','B']);clock=8;await s.tick();await Promise.resolve();assert.equal(calls.length,1);
 clock=75;await s.tick();assert.deepEqual(layouts.at(-1),['B','NOW','A','C']);
 clock=100;await s.tick();await Promise.resolve();assert.equal(calls.length,2);assert.equal(calls[1].snapshot.prompts.b,'stand');s.acknowledge(calls[1].snapshot.receipt);assert.equal(s.snapshot().prompts.b,'');
 clock=180;await s.tick();assert.equal(s.status().state,'completed');assert.equal(s.canGenerate(),false);
 // Natural end performs the same release as Stop: layout restored, ownership returned.
 assert.deepEqual(layouts.at(-1),['NOW','C','A','B']);assert.equal(s.ownsLayout(),false);
 await s.stop();assert.deepEqual(layouts.at(-1),['NOW','C','A','B']);assert.equal(s.ownsLayout(),false);
});
test('Preview never generates and pause excludes wall time',async()=>{
 let clock=0,calls=0;const s=createOperatorScenario({now:()=>clock,setLayout:()=>{},generate:async()=>{calls++;}});
 s.load(plan,'SCN-001.csv');await s.play(true,['A','B','C','NOW']);clock=6;s.pause();clock=60;await s.tick();assert.equal(s.status().elapsedSec,6);s.pause();clock=62;await s.tick();assert.equal(calls,0);assert.equal(s.status().skippedGenerations,1);
});
test('loading another plan clears previous run generation results',async()=>{
 let clock=0;const s=createOperatorScenario({now:()=>clock,setLayout:()=>{},generate:async()=>{throw Error('must not generate');}});
 s.load(plan,'old.csv');await s.play(true,['A','B','C','NOW']);clock=8;await s.tick();assert.equal(s.status().skippedGenerations,1);await s.stop();
 s.load({version:1,id:'mapping-only',durationSec:20,loop:false,cues:[{id:'note',atSec:0,note:'No generation'}]},'new.csv');
 const loaded=s.status();assert.equal(loaded.state,'ready');assert.equal(loaded.runId,'');assert.equal(loaded.requestedGenerations,0);assert.equal(loaded.skippedGenerations,0);assert.deepEqual(loaded.generationCues,[]);assert.equal(loaded.lastGenerationReason,'');
});

test('busy cue is recorded once and never automatically retried',async()=>{
 let clock=0,calls=0;const s=createOperatorScenario({now:()=>clock,setLayout:()=>{},generate:async()=>{calls++;throw Error('busy');}});
 s.load(plan,'SCN-001.csv');await s.play(false,['A','B','C','NOW']);clock=8;await s.tick();await Promise.resolve();await s.tick();assert.equal(calls,1);assert.equal(s.status().lastGenerationReason,'busy');
});
test('late catch-up skips old generations and applies only the final layout',async()=>{
 let clock=0,calls=0;const layouts:any[]=[];const s=createOperatorScenario({now:()=>clock,setLayout:x=>{layouts.push(x);},generate:async()=>{calls++;}});
 s.load(plan,'SCN-001.csv');await s.play(false,['A','B','C','NOW']);clock=101;await s.tick();assert.equal(calls,1);assert.equal(s.status().generationCues[0].skipped,'late');assert.equal(layouts.length,2);
});
test('asset_only without active image rejects before generation submission',async()=>{
 const s=createOperatorScenario({setLayout:()=>{},generate:async()=>{}});s.load({...plan,cues:[{id:'m',atSec:0,sceneModes:{gen_a:'asset_only'}}]},'m.csv');await s.play(false,['A','B','C','NOW']);assert.throws(()=>s.captureSnapshot(),/active image/);
});

test('mapping-only plan generates zero, Preview still routes legacy slots, and Stop clears transient mapping',async()=>{let time=0,calls=0;const rows:any[]=[],layouts:any[]=[];const s=createOperatorScenario({now:()=>time,setLayout:l=>{layouts.push(l);},generate:async()=>{calls++;},outputMapping:{begin:async x=>{rows.push(['begin',x.preview]);},apply:async x=>{rows.push(['apply',x]);},stop:async()=>{rows.push(['stop']);}}});s.load({...plan,durationSec:3,cues:[{id:'p',atSec:0,layout:['B','C','A','NOW'],outputs:[{id:'screen-7',patch:{source:'b'}}]},{id:'q',atSec:1,outputs:[{id:'screen-7',patch:{visible:false}}]}]},'mapping.csv');await s.play(true,['A','B','C','NOW']);time=1;await s.tick();await s.stop();assert.equal(calls,0);assert.deepEqual(rows.map(r=>r[0]),['begin','apply','apply','stop']);assert.deepEqual(layouts,[['B','C','A','NOW'],['A','B','C','NOW']]);});
test('mapping conflict pauses clock and reports error without submitting generation',async()=>{let calls=0;const s=createOperatorScenario({setLayout:()=>{},generate:async()=>{calls++;},outputMapping:{begin:async()=>{},apply:async()=>{throw Error('manual conflict');},stop:async()=>{}}});s.load({...plan,cues:[{id:'p',atSec:0,outputs:[{id:'screen-7',patch:{visible:false}}],generate:true}]},'bad.csv');await assert.rejects(s.play(false,['A','B','C','NOW']),/manual/);assert.equal(s.status().state,'paused');assert.match(s.status().lastOutputError,/manual/);assert.equal(calls,0);await s.stop();});

const settingsPlan:OperatorPlan={version:1,id:'SCN-SETTINGS-001',durationSec:20,loop:false,cues:[{id:'d',atSec:0,settings:{scenes:{a:{distanceSec:10}}}},{id:'p',atSec:4,settings:{presence:.5}},{id:'h',atSec:12,hold:'pause'}]};
const settingsMock=(fail?:string)=>{const rows:any[]=[];return{rows,port:{begin:async(x:any)=>{rows.push(['begin',x.runId]);},apply:async(x:any)=>{if(fail&&JSON.stringify(x).includes(fail))throw Error('settings rejected');rows.push(['apply',x]);},stop:async()=>{rows.push(['stop']);return [] as string[];}}};};
test('Preview records setting cues as skipped(preview) with the change and never applies them',async()=>{let clock=0;const m=settingsMock(),s=createOperatorScenario({now:()=>clock,setLayout:()=>{},generate:async()=>{throw Error('must not generate');},settings:m.port});s.load(settingsPlan,'s.csv');await s.play(true,['A','B','C','NOW']);clock=12;await s.tick();const st=s.status();assert.deepEqual(m.rows,[]);assert.equal(st.skippedSettings,3);assert.equal(st.appliedSettings,0);assert.equal(st.lastSettingsSkipped,'preview');assert.deepEqual(st.settingsCues.map((r:any)=>[r.cueId,r.skipped,r.change]),[['d','preview','scenes.a.distanceSec=10'],['p','preview','presence=0.5'],['h','preview','generation.pause']]);await s.stop();assert.deepEqual(m.rows,[]);});
test('ref_image rows resolve saved cutout names when the cue runs; a missing name fails only that row; Preview skips',async()=>{
 const U='11111111-1111-4111-8111-111111111111';let clock=0,saved=false;const m=settingsMock();
 const s=createOperatorScenario({now:()=>clock,setLayout:()=>{},generate:async()=>{},settings:m.port,resolveReferenceNames:async names=>names[0]==='cup'&&saved?{ids:[U],missing:[]}:{ids:[],missing:[...names]}});
 const refPlan:OperatorPlan={version:1,id:'REF',durationSec:30,loop:false,cues:[{id:'r1',atSec:0,refImages:{scene:'b',field:'continuous',names:['cup']}},{id:'r2',atSec:10,refImages:{scene:'b',field:'oneShot',names:['cup']}},{id:'r3',atSec:20,refImages:{scene:'b',field:'continuous',names:[]}}]};
 s.load(refPlan,'r.csv');await s.play(false,['A','B','C','NOW']);
 let st=s.status();assert.equal(st.failedSettings,1);assert.match(st.lastSettingsError,/Reference image not found: cup/);
 saved=true;clock=10;await s.tick();clock=20;await s.tick();st=s.status();
 assert.deepEqual(m.rows.filter(r=>r[0]==='apply').map(r=>r[1]),[{settings:{scenes:{b:{oneShotPersonReferenceIds:[U]}}}},{settings:{scenes:{b:{continuousPersonReferenceIds:[]}}}}]);
 assert.deepEqual(st.settingsCues.map((r:any)=>[r.cueId,r.status,r.change]),[['r1','failed','scenes.b.continuousRefImages=cup'],['r2','applied','scenes.b.oneShotRefImages=cup'],['r3','applied','scenes.b.continuousRefImages=(clear)']]);
 await s.stop();
 const p=createOperatorScenario({setLayout:()=>{},generate:async()=>{},settings:m.port,resolveReferenceNames:async()=>{throw Error('must not resolve in preview');}});
 p.load(refPlan,'r.csv');await p.play(true,['A','B','C','NOW']);assert.equal(p.status().skippedSettings,1);await p.stop();
});
test('ref_image files use the IDs registered at Load, merged with saved names; unregistered files fail that row',async()=>{
 const F='22222222-2222-4222-8222-222222222222',N='33333333-3333-4333-8333-333333333333';const m=settingsMock();
 const s=createOperatorScenario({setLayout:()=>{},generate:async()=>{},settings:m.port,resolveReferenceNames:async()=>({ids:[N],missing:[]})});
 s.load({version:1,id:'F',durationSec:10,loop:false,cues:[{id:'f1',atSec:0,refImages:{scene:'a',field:'continuous',names:['cup'],files:['p.jpg'],ids:[F]}},{id:'f2',atSec:0,refImages:{scene:'c',field:'oneShot',names:[],files:['q.png']}}]},'f.csv');
 await s.play(false,['A','B','C','NOW']);
 assert.deepEqual(m.rows.filter(r=>r[0]==='apply').map(r=>r[1]),[{settings:{scenes:{a:{continuousPersonReferenceIds:[F,N]}}}}]);
 const st=s.status();assert.deepEqual(st.settingsCues.map((r:any)=>[r.cueId,r.status,r.change]),[['f1','applied','scenes.a.continuousRefImages=cup|p.jpg'],['f2','failed','scenes.c.oneShotRefImages=q.png']]);
 assert.match(st.lastSettingsError,/not registered at Load/);await s.stop();
});
test('Live applies setting cues, a failing row is recorded alone and the run continues, end restores once',async()=>{let clock=0;const m=settingsMock('presence'),s=createOperatorScenario({now:()=>clock,setLayout:()=>{},generate:async()=>{},settings:m.port});s.load(settingsPlan,'s.csv');await s.play(false,['A','B','C','NOW']);clock=12;await s.tick();let st=s.status();assert.equal(st.state,'running');assert.equal(st.appliedSettings,2);assert.equal(st.failedSettings,1);assert.match(st.lastSettingsError,/^p \(presence=0\.5\): settings rejected/);assert.equal(st.settingsCues[1].status,'failed');clock=20;await s.tick();st=s.status();assert.equal(st.state,'completed');assert.deepEqual(m.rows.map(r=>r[0]),['begin','apply','apply','stop']);await s.stop();assert.equal(m.rows.length,4);});
test('settings plan refuses Live play without a settings port but Preview still runs',async()=>{const s=createOperatorScenario({setLayout:()=>{},generate:async()=>{}});s.load(settingsPlan,'s.csv');await assert.rejects(s.play(false,['A','B','C','NOW']),/settings control is unavailable/);await s.play(true,['A','B','C','NOW']);assert.equal(s.status().skippedSettings,1);await s.stop();});

test('output_* row aimed at a missing screen yields a non-fatal warning; channels and existing screens do not',async()=>{
 const {checkOperatorPlan}=await import('./operatorScenario');const os=await import('node:os'),fsp=await import('node:fs/promises'),pth=await import('node:path');
 const python=process.env.OPERATOR_TEST_PYTHON??pth.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe');
 const root=await fsp.mkdtemp(pth.join(os.tmpdir(),'scn-missing-screen-'));
 await fsp.writeFile(pth.join(root,'m.csv'),'seconds,action,target,value\n0,scenario,,MISSING-SCREEN\n0,output_visible,screen-2,true\n4,output_visible,screen-99,false\n4,output_labels,current-now,true\n8,end,,\n');
 const warn=(await checkOperatorPlan(root,'m.csv',python,async()=>['screen-1','screen-2'])).formatWarnings.filter(w=>w.message.includes('does not exist'));
 assert.deepEqual(warn.map(w=>[w.row,w.severity,w.message]),[[4,'warning','target screen-99 does not exist in the current browser outputs']]);
 assert.equal((await checkOperatorPlan(root,'m.csv',python)).formatWarnings.filter(w=>w.message.includes('does not exist')).length,0);
 assert.equal((await checkOperatorPlan(root,'m.csv',python,async()=>{throw Error('store down');})).plan.cues.length>0,true);
});
test('autoCaptureMode follows the run own live mode cue; preview, pause, manual and end clear it; end calls finished once',async()=>{
 let clock=0;const m=settingsMock(),finished:any[]=[];
 const modePlan:OperatorPlan={version:1,id:'AUTO',durationSec:30,loop:false,cues:[{id:'m',atSec:0,settings:{mode:'timer'}},{id:'m2',atSec:10,settings:{mode:'manual'}}]};
 const s=createOperatorScenario({now:()=>clock,setLayout:()=>{},generate:async()=>{},settings:m.port,finished:info=>{finished.push(info);}});
 s.load(modePlan,'a.csv');await s.play(true,['A','B','C','NOW']);assert.equal(s.autoCaptureMode(),undefined);await s.stop();
 s.load(modePlan,'a.csv');await s.play(false,['A','B','C','NOW']);assert.equal(s.autoCaptureMode(),'timer');
 s.pause();assert.equal(s.autoCaptureMode(),undefined);s.pause();assert.equal(s.autoCaptureMode(),'timer');
 clock=10;await s.tick();assert.equal(s.autoCaptureMode(),undefined);
 clock=30;await s.tick();assert.equal(s.status().state,'completed');assert.equal(s.ownsLayout(),false);
 const live=finished.filter(f=>!f.previewOnly);assert.equal(live.length,1);assert.equal(live[0].reason,'end');assert.deepEqual(live[0].cueIds,['m','m2']);
 await s.stop();assert.equal(finished.filter(f=>!f.previewOnly).length,1);
});

// wait rows (`seconds,wait,,label|timeoutSec`): the clock stops at the row until NEXT or the timeout.
const waitPlan=(extra:Partial<OperatorPlan>={}):OperatorPlan=>({version:1,id:'WAIT',durationSec:60,loop:false,cues:[
 {id:'row-0002',atSec:0,layout:['display_a','display_b','display_c','display_now']},
 {id:'row-0003',atSec:10,prompts:{gen_a:'before'}},
 {id:'row-0004',atSec:10,generate:true},
 {id:'row-0005',atSec:10,wait:{label:'区切り1',timeoutSec:null}},
 {id:'row-0006',atSec:10,prompts:{gen_b:'after'}},
 {id:'row-0007',atSec:20,layout:['display_b','display_a','display_c','display_now']},
 {id:'row-0008',atSec:30,wait:{label:'',timeoutSec:5}},
 {id:'row-0009',atSec:40,prompts:{gen_c:'last'}}],...extra});
test('wait freezes the clock at its second; rows before it (same second) run, rows after do not; generation before it still goes out',async()=>{
 let clock=0;const calls:any[]=[],events:any[]=[];
 const s=createOperatorScenario({now:()=>clock,setLayout:()=>{},generate:async r=>{calls.push(r);return {captureId:'c1'};},event:row=>events.push(row)});
 s.load(waitPlan(),'w.csv');await s.play(false,['A','B','C','NOW']);
 let st=s.status();assert.equal(st.segment,1);assert.equal(st.segments,3);assert.equal(st.waiting,null);assert.equal(st.segmentRemainingSec,10);
 clock=10.4;await s.tick();await Promise.resolve();
 st=s.status();assert.equal(st.state,'waiting');assert.equal(st.status,'waiting');assert.equal(st.elapsedSec,10);
 assert.deepEqual(st.cueIds,['row-0002','row-0003','row-0004','row-0005']);assert.equal(st.prompts.gen_a,'before');assert.equal(st.prompts.gen_b,'');
 assert.equal(calls.length,1,'generate row before the wait is requested');assert.equal(s.canGenerate(),true,'in-flight scenario request is still authorized');
 assert.deepEqual(st.waiting,{cueId:'row-0005',label:'区切り1',timeoutSec:null,waitingSec:0});assert.equal(st.segment,1);assert.equal(st.segmentRemainingSec,null);
 assert.ok(events.some(e=>e.event==='wait.started'&&e.cueId==='row-0005'&&e.label==='区切り1'&&e.timeoutSec===null));
 clock=500;await s.tick();st=s.status();assert.equal(st.state,'waiting');assert.equal(st.elapsedSec,10,'no timeout: waits forever');assert.equal(st.waiting!.waitingSec,489.6);
 s.pause();assert.equal(s.status().state,'waiting','Pause during a wait keeps waiting');
 assert.deepEqual(s.next({source:'main'}),{advanced:true,segment:2});
 assert.ok(events.some(e=>e.event==='wait.released'&&e.reason==='next'&&e.cueId==='row-0005'&&e.source==='main'));
 st=s.status();assert.equal(st.state,'running');assert.equal(st.segment,2);assert.equal(st.waiting,null);
 await s.tick();assert.equal(s.status().prompts.gen_b,'after','rows after the wait run once NEXT is pressed');
 clock=505;await s.tick();assert.equal(s.status().elapsedSec,15,'clock continues from the frozen second');assert.equal(s.status().segmentRemainingSec,15);
 await s.stop();
});
test('next when not waiting returns not_waiting; timeout resumes by itself; end after the last segment completes and restores',async()=>{
 let clock=0;const layouts:any[]=[],events:any[]=[],finished:any[]=[];
 const s=createOperatorScenario({now:()=>clock,setLayout:x=>{layouts.push(x);},generate:async()=>({}),event:row=>events.push(row),finished:info=>{finished.push(info);}});
 assert.deepEqual(s.next(),{advanced:false,reason:'not_waiting'});
 s.load(waitPlan(),'w.csv');assert.deepEqual(s.next(),{advanced:false,reason:'not_waiting'});
 await s.play(false,['NOW','C','A','B']);assert.deepEqual(s.next(),{advanced:false,reason:'not_waiting'});
 clock=10;await s.tick();assert.equal(s.next().advanced,true);
 clock=30;await s.tick();let st=s.status();assert.equal(st.state,'waiting');assert.equal(st.segment,2);assert.deepEqual(st.waiting,{cueId:'row-0008',label:'',timeoutSec:5,waitingSec:0});
 clock=34.9;await s.tick();assert.equal(s.status().state,'waiting');
 clock=35;await s.tick();st=s.status();assert.equal(st.state,'running');assert.equal(st.segment,3);assert.equal(st.elapsedSec,30);
 assert.ok(events.some(e=>e.event==='wait.released'&&e.reason==='timeout'&&e.cueId==='row-0008'&&e.waitedSec===5));
 clock=45;await s.tick();assert.equal(s.status().prompts.gen_c,'last');
 clock=65;await s.tick();st=s.status();assert.equal(st.state,'completed');assert.equal(s.ownsLayout(),false);
 assert.deepEqual(layouts.at(-1),['NOW','C','A','B'],'natural end restores the layout');assert.equal(finished.length,1);assert.equal(finished[0].reason,'end');
});
test('Preview waits too; Stop during a wait clears it; autoCaptureMode is undefined while waiting',async()=>{
 let clock=0;const m=settingsMock(),events:any[]=[];
 const p=createOperatorScenario({now:()=>clock,setLayout:()=>{},generate:async()=>{throw Error('must not generate');},event:row=>events.push(row)});
 p.load(waitPlan(),'w.csv');await p.play(true,['A','B','C','NOW']);clock=12;await p.tick();
 assert.equal(p.status().state,'waiting');assert.equal(p.status().previewOnly,true);assert.equal(p.canGenerate(),false);
 await p.stop();const st=p.status();assert.equal(st.state,'stopped');assert.equal(st.waiting,null);assert.equal(p.ownsLayout(),false);assert.deepEqual(p.next(),{advanced:false,reason:'not_waiting'});
 assert.ok(events.some(e=>e.event==='wait.released'&&e.reason==='stop'));
 clock=0;const s=createOperatorScenario({now:()=>clock,setLayout:()=>{},generate:async()=>({}),settings:m.port});
 s.load({version:1,id:'AUTO-WAIT',durationSec:30,loop:false,cues:[{id:'m',atSec:0,settings:{mode:'chain'}},{id:'w',atSec:5,wait:{label:'x',timeoutSec:null}}]},'a.csv');
 await s.play(false,['A','B','C','NOW']);assert.equal(s.autoCaptureMode(),'chain');
 clock=5;await s.tick();assert.equal(s.status().state,'waiting');assert.equal(s.autoCaptureMode(),undefined,'no auto capture while waiting');
 s.next();assert.equal(s.autoCaptureMode(),'chain');await s.stop();
});
test('loop plans wait again every cycle with correct cycle math',async()=>{
 let clock=0;const s=createOperatorScenario({now:()=>clock,setLayout:()=>{},generate:async()=>({})});
 s.load({version:1,id:'LOOPW',durationSec:20,loop:true,cues:[{id:'a',atSec:0,prompts:{gen_a:'start'}},{id:'w',atSec:5,wait:{label:'L',timeoutSec:null}},{id:'b',atSec:6,prompts:{gen_b:'after'}}]},'l.csv');
 await s.play(true,['A','B','C','NOW']);clock=5;await s.tick();assert.equal(s.status().state,'waiting');assert.equal(s.status().elapsedSec,5);
 clock=100;s.next();clock=107;await s.tick();let st=s.status();assert.equal(st.elapsedSec,12);assert.equal(st.prompts.gen_b,'after');assert.equal(st.segment,2);
 clock=115;await s.tick();st=s.status();assert.equal(st.elapsedSec,20);assert.equal(st.state,'running');assert.equal(st.segment,1,'new cycle resets segments');assert.deepEqual(st.cueIds,['a']);
 clock=120;await s.tick();st=s.status();assert.equal(st.state,'waiting');assert.equal(st.elapsedSec,25,'frozen at cycle 1 + 5 s');
 clock=130;await s.tick();assert.equal(s.status().elapsedSec,25);
 s.next();clock=131;await s.tick();st=s.status();assert.equal(st.elapsedSec,26);assert.equal(st.prompts.gen_b,'after');
 await s.stop();
});
test('late catch-up stops at the wait: rows after it are not applied in the same tick',async()=>{
 let clock=0,calls=0;const s=createOperatorScenario({now:()=>clock,setLayout:()=>{},generate:async()=>{calls++;}});
 s.load(waitPlan(),'w.csv');await s.play(false,['A','B','C','NOW']);clock=59;await s.tick();
 const st=s.status();assert.equal(st.state,'waiting');assert.equal(st.elapsedSec,10);assert.equal(st.cueIds.at(-1),'row-0005');assert.equal(st.generationCues[0].skipped,'late');assert.equal(calls,0);await s.stop();
});

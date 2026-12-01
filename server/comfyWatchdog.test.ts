import test from 'node:test';
import assert from 'node:assert/strict';
import {watchdogStep,localComfyTarget,WATCHDOG_DEFAULTS} from './comfyWatchdog';

test('starts only after consecutive misses, then waits for the cooldown',()=>{
 let s={misses:0,lastStartAt:0};const t0=10*60_000;
 let r=watchdogStep(s,false,t0);assert.equal(r.start,false);s=r.state;
 r=watchdogStep(s,false,t0+30_000);assert.equal(r.start,false);s=r.state;
 r=watchdogStep(s,false,t0+60_000);assert.equal(r.start,true);s=r.state;
 for(let i=1;i<=6;i++){r=watchdogStep(s,false,t0+60_000+i*30_000);assert.equal(r.start,false);s=r.state;}
 r=watchdogStep(s,false,t0+60_000+WATCHDOG_DEFAULTS.cooldownMs);assert.equal(r.start,true);
});
test('an answering port resets the miss count',()=>{
 let s={misses:2,lastStartAt:0};
 s=watchdogStep(s,true,1e9).state;assert.equal(s.misses,0);
 assert.equal(watchdogStep(s,false,1e9).start,false);
});
test('only a local ComfyUI is watched',()=>{
 assert.deepEqual(localComfyTarget('http://127.0.0.1:8001'),{host:'127.0.0.1',port:8001});
 assert.deepEqual(localComfyTarget(undefined),{host:'127.0.0.1',port:8001});
 assert.deepEqual(localComfyTarget('http://localhost:8001/'),{host:'127.0.0.1',port:8001});
 assert.equal(localComfyTarget('http://100.77.14.9:8001'),null);
});

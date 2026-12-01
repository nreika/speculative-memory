import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pickMode,modeFrames,modeDelayMs,spawnCount,strengthFactor} from './noise.mjs';

// The numbers below are the ones in noise_window.py; noise.mjs must keep them.
const N=100000;
const range=(fn,mode)=>{let lo=Infinity,hi=-Infinity,sum=0;for(let i=0;i<N;i++){const v=fn(mode);lo=Math.min(lo,v);hi=Math.max(hi,v);sum+=v;}return {lo,hi,mean:sum/N};};

test('rhythm: calm 50% / burst 35% / freeze 15%',()=>{
 const count={calm:0,burst:0,freeze:0};for(let i=0;i<N;i++)count[pickMode()]++;
 assert.ok(Math.abs(count.calm/N-0.5)<0.01);assert.ok(Math.abs(count.burst/N-0.35)<0.01);assert.ok(Math.abs(count.freeze/N-0.15)<0.01);
});

test('frames per state and delay between frames match the Python version',()=>{
 for(const [mode,frames,delay] of [['calm',[10,89],[25,119]],['burst',[3,29],[10,39]],['freeze',[1,7],[80,399]]]){
  const f=range(modeFrames,mode),d=range(modeDelayMs,mode);
  assert.deepEqual([f.lo,f.hi],frames,mode+' frames');
  assert.deepEqual([d.lo,d.hi],delay,mode+' delay');
 }
});

test('lines per frame: calm Poisson(1.5), burst 15-89, freeze Poisson(4) at strength 50',()=>{
 const calm=range(m=>spawnCount(m,1),'calm'),burst=range(m=>spawnCount(m,1),'burst'),freeze=range(m=>spawnCount(m,1),'freeze');
 assert.ok(Math.abs(calm.mean-1.5)<0.03,'calm mean '+calm.mean);
 assert.deepEqual([burst.lo,burst.hi],[15,89]);assert.ok(Math.abs(burst.mean-52)<0.4);
 assert.ok(Math.abs(freeze.mean-4)<0.05,'freeze mean '+freeze.mean);
});

test('strength: off unless enabled, 50 = the original (1), clamps to 1-100',()=>{
 assert.equal(strengthFactor(undefined),0);
 assert.equal(strengthFactor({noise:{enabled:false,strength:80}}),0);
 assert.equal(strengthFactor({noise:{enabled:true,strength:50}}),1);
 assert.equal(strengthFactor({noise:{enabled:true}}),1);
 assert.equal(strengthFactor({noise:{enabled:true,strength:100}}),2);
 assert.equal(strengthFactor({noise:{enabled:true,strength:500}}),2);
 assert.equal(strengthFactor({noise:{enabled:true,strength:0}}),0.02);
});

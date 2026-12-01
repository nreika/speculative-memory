import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type {AddressInfo} from 'node:net';
import {registerStreamDeckRoutes,streamDeckPeerAllowed,type StreamDeckRouteOptions} from './streamDeck';

const TOKEN='synthetic-streamdeck-token-0123456789';
async function serve(overrides:Partial<StreamDeckRouteOptions>={}){
 let clock=1000,token:string|undefined=TOKEN,nextResult:{advanced:boolean;reason?:string;segment?:number}={advanced:true,segment:2},nextCalls=0;
 const app=express();
 registerStreamDeckRoutes(app,{token:()=>token,now:()=>clock,status:()=>({schema:1,ready:true,text:'WAIT 1/3'}),next:async()=>{nextCalls++;return nextResult;},...overrides});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const call=(method:'GET'|'POST',route:string,headers:Record<string,string>={})=>fetch(base+route,{method,headers}).then(async r=>({status:r.status,headers:r.headers,body:await r.json()}));
 return {call,set token(v:string|undefined){token=v;},set clock(v:number){clock=v;},get clock(){return clock;},set next(v:typeof nextResult){nextResult=v;},get nextCalls(){return nextCalls;},close:()=>new Promise(r=>server.close(r))};
}
const auth={'x-streamdeck-token':TOKEN};

test('503 when STREAMDECK_TOKEN is not configured',async()=>{
 const s=await serve();s.token=undefined;
 try{
  for(const [m,r] of [['GET','/api/streamdeck/status'],['POST','/api/streamdeck/next']] as const){const res=await s.call(m,r,auth);assert.equal(res.status,503);assert.deepEqual(res.body,{ok:false,error:'Stream Deck token is not configured'});}
  s.token='   ';assert.equal((await s.call('GET','/api/streamdeck/status',auth)).status,503,'blank env counts as missing');
  assert.equal(s.nextCalls,0);
 }finally{await s.close();}
});
test('401 for a missing, wrong or different-length token; the token in the query string is ignored',async()=>{
 const s=await serve();
 try{
  assert.equal((await s.call('GET','/api/streamdeck/status')).status,401);
  assert.equal((await s.call('GET','/api/streamdeck/status',{'x-streamdeck-token':TOKEN.slice(0,-1)+'x'})).status,401);
  assert.equal((await s.call('GET','/api/streamdeck/status',{'x-streamdeck-token':'short'})).status,401);
  assert.equal((await s.call('GET','/api/streamdeck/status?token='+TOKEN)).status,401);
  assert.equal((await s.call('POST','/api/streamdeck/next?x-streamdeck-token='+TOKEN)).status,401);
  assert.equal(s.nextCalls,0);
  const ok=await s.call('GET','/api/streamdeck/status?ignored=1',auth);assert.equal(ok.status,200,'other query parameters are ignored, not rejected');
 }finally{await s.close();}
});
test('status passes the operator JSON through with no-store and no CORS headers',async()=>{
 const s=await serve();
 try{
  const res=await s.call('GET','/api/streamdeck/status',{...auth,origin:'http://example.invalid'});
  assert.equal(res.status,200);assert.deepEqual(res.body,{schema:1,ready:true,text:'WAIT 1/3'});
  assert.equal(res.headers.get('cache-control'),'no-store');assert.equal(res.headers.get('access-control-allow-origin'),null);
 }finally{await s.close();}
});
test('next: 200 when advanced, 409 with reason when refused, 409 debounced within 800 ms of an accepted press',async()=>{
 const s=await serve();
 try{
  let res=await s.call('POST','/api/streamdeck/next',auth);assert.equal(res.status,200);assert.deepEqual(res.body,{ok:true,advanced:true,segment:2});
  s.clock+=799;res=await s.call('POST','/api/streamdeck/next',auth);assert.equal(res.status,409);assert.deepEqual(res.body,{ok:false,reason:'debounced'});assert.equal(s.nextCalls,1,'debounced press never reaches the scenario');
  s.clock+=1;s.next={advanced:false,reason:'not_waiting'};res=await s.call('POST','/api/streamdeck/next',auth);assert.equal(res.status,409);assert.deepEqual(res.body,{ok:false,reason:'not_waiting'});
  s.clock+=10;s.next={advanced:false,reason:'generating'};res=await s.call('POST','/api/streamdeck/next',auth);assert.equal(res.status,409);assert.deepEqual(res.body,{ok:false,reason:'generating'});
  s.next={advanced:true,segment:3};res=await s.call('POST','/api/streamdeck/next',auth);assert.equal(res.status,200,'refusals do not start the debounce window');assert.equal(res.body.segment,3);
 }finally{await s.close();}
});
test('operator errors keep their status (503 while the native operator initializes)',async()=>{
 const s=await serve({status:()=>{throw Object.assign(Error('Native operator is initializing'),{statusCode:503});},next:async()=>{throw Object.assign(Error('Native operator is initializing'),{statusCode:503});}});
 try{
  let res=await s.call('GET','/api/streamdeck/status',auth);assert.equal(res.status,503);assert.equal(res.body.error,'Native operator is initializing');
  res=await s.call('POST','/api/streamdeck/next',auth);assert.equal(res.status,503);
 }finally{await s.close();}
});
test('peer check: loopback and Tailscale allowed, public refused, LAN only when opted in',async()=>{
 for(const a of ['127.0.0.1','::1','::ffff:127.0.0.1','100.64.0.1','100.127.255.254','fd7a:115c:a1e0::1'])assert.equal(streamDeckPeerAllowed(a,{}),true,a);
 for(const a of ['8.8.8.8','100.128.0.1','192.168.1.5',''])assert.equal(streamDeckPeerAllowed(a,{}),false,a);
 assert.equal(streamDeckPeerAllowed('192.168.1.5',{TD_CONTROL_ALLOW_LAN:'1'}),true);
 const s=await serve({peerAllowed:()=>false});
 try{assert.equal((await s.call('GET','/api/streamdeck/status',auth)).status,403);}finally{await s.close();}
});

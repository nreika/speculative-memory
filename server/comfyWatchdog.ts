// ComfyUI :8001 watchdog (2026-11-12). ComfyUI stopped silently on 2026-11-08 17:23 and stayed down for three days while
// every capture failed with ECONNREFUSED 8001. Node now checks the port and, after a few consecutive misses, runs
// scripts/start-comfy8001.ps1 (idempotent: it does nothing while :8001 listens). Spawned hidden from Node, so no console
// window flashes over the full-screen output pages. Only for a local ComfyUI URL; COMFY_WATCHDOG=off disables it.
import net from 'node:net';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {selectedLocalImageUrl} from './generation/imageEngine';

export interface WatchdogState {misses:number;lastStartAt:number}
export interface WatchdogOptions {intervalMs:number;missesBeforeStart:number;cooldownMs:number}
export const WATCHDOG_DEFAULTS:WatchdogOptions={intervalMs:30_000,missesBeforeStart:3,cooldownMs:5*60_000};

/** One tick of the decision: returns the next state and whether to start ComfyUI now. */
export function watchdogStep(state:WatchdogState,up:boolean,now:number,options:WatchdogOptions=WATCHDOG_DEFAULTS):{state:WatchdogState;start:boolean}{
 if(up)return {state:{...state,misses:0},start:false};
 const misses=state.misses+1;
 if(misses>=options.missesBeforeStart&&now-state.lastStartAt>=options.cooldownMs)return {state:{misses:0,lastStartAt:now},start:true};
 return {state:{...state,misses},start:false};
}

/** host/port of a local ComfyUI URL, or null when it is remote (nothing for this PC to start). */
export function localComfyTarget(url:string|undefined):{host:string;port:number}|null{
 try{
  const u=new URL(url||'http://127.0.0.1:8001');
  if(!['127.0.0.1','localhost','::1','[::1]'].includes(u.hostname))return null;
  return {host:u.hostname==='localhost'?'127.0.0.1':u.hostname.replace(/^\[|\]$/g,''),port:Number(u.port||80)};
 }catch{return null;}
}

function portOpen(host:string,port:number,timeoutMs=3000):Promise<boolean>{
 return new Promise(resolve=>{
  const socket=net.connect({host,port});
  const done=(ok:boolean)=>{socket.destroy();resolve(ok);};
  socket.setTimeout(timeoutMs,()=>done(false));
  socket.once('connect',()=>done(true));socket.once('error',()=>done(false));
 });
}

export function startComfyWatchdog(env:NodeJS.ProcessEnv=process.env,options:WatchdogOptions=WATCHDOG_DEFAULTS){
 if(process.platform!=='win32'||env.COMFY_WATCHDOG==='off')return;
 const target=localComfyTarget(selectedLocalImageUrl(env));if(!target||target.port!==8001)return; // start-comfy8001.ps1 starts only :8001
 const script=path.resolve('scripts/start-comfy8001.ps1');
 let state:WatchdogState={misses:0,lastStartAt:0},busy=false;
 const timer=setInterval(async()=>{
  if(busy)return;busy=true;
  try{
   const up=await portOpen(target.host,target.port);
   const step=watchdogStep(state,up,Date.now(),options);state=step.state;
   if(!step.start)return;
   console.error(`[comfy-watchdog] ${new Date().toISOString()} ComfyUI :${target.port} not answering for ${options.missesBeforeStart} checks -> start-comfy8001.ps1`);
   const ps=path.join(env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
   // Not detached: a detached hidden child never ran (tested 2026-11-12). ComfyUI itself is created through Win32_Process.Create
   // in the script, so it is outside the Node process tree. The script's one-line result goes to the server log.
   const child=spawn(ps,['-NoProfile','-ExecutionPolicy','Bypass','-File',script],{windowsHide:true,stdio:['ignore','pipe','pipe']});
   child.stdout.on('data',d=>console.error(`[comfy-watchdog] ${String(d).trim()}`));child.stderr.on('data',d=>console.error(`[comfy-watchdog] ${String(d).trim()}`));
   child.on('error',error=>console.error('[comfy-watchdog] start failed',String(error)));
  }finally{busy=false;}
 },options.intervalMs);
 timer.unref();
 console.log(`[comfy-watchdog] watching ${target.host}:${target.port} every ${options.intervalMs/1000}s`);
}

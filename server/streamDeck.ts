/**
 * Stream Deck on the laptop (Elgato app + an HTTP "API Request" plugin) -> scenario NEXT at CSV wait rows.
 *  GET  /api/streamdeck/status  polled for the key title / state (JSON from the native operator)
 *  POST /api/streamdeck/next    advances a wait (no body needed; any body is ignored)
 * Auth: header x-streamdeck-token must equal STREAMDECK_TOKEN (read per request; never from the URL). Missing env -> 503.
 * Peers: loopback, Tailscale (100.64/10, fd7a:115c:a1e0::/48) or, with TD_CONTROL_ALLOW_LAN=1, RFC1918 LAN; no Host allowlist
 * (the laptop calls the main PC by its tailnet name or IP on :3000). Not served by the public gate (its allowlist has no such route).
 * Mount before the global cors() so no CORS headers are added.
 */
import {timingSafeEqual} from 'node:crypto';
import net from 'node:net';
import type {Express,Request,Response} from 'express';

export interface StreamDeckRouteOptions {
 status:()=>Promise<unknown>|unknown;
 next:()=>Promise<{advanced:boolean;reason?:string;segment?:number}>|{advanced:boolean;reason?:string;segment?:number};
 token:()=>string|undefined;
 now?:()=>number;
 /** Socket peer check; default: loopback / Tailscale / (opt-in) LAN. */
 peerAllowed?:(address:string|undefined)=>boolean;
}
export const STREAMDECK_DEBOUNCE_MS=800;

export function streamDeckPeerAllowed(raw='',env:NodeJS.ProcessEnv=process.env):boolean{
 const address=String(raw).replace(/^::ffff:/,'');
 if(address==='::1'||address.startsWith('127.'))return true;
 if(net.isIP(address)===4){
  const [a,b]=address.split('.').map(Number);
  if(a===100&&b>=64&&b<=127)return true;
  return env.TD_CONTROL_ALLOW_LAN==='1'&&(a===10||a===172&&b>=16&&b<=31||a===192&&b===168);
 }
 return address.toLowerCase().startsWith('fd7a:115c:a1e0:');
}
function tokenMatches(expected:string,given:unknown):boolean{
 if(typeof given!=='string'||!given)return false;
 const a=Buffer.from(expected,'utf8'),b=Buffer.from(given,'utf8');
 return a.length===b.length&&timingSafeEqual(a,b);
}

export function registerStreamDeckRoutes(app:Express,options:StreamDeckRouteOptions){
 const now=options.now??(()=>Date.now()),peerAllowed=options.peerAllowed??(address=>streamDeckPeerAllowed(address));
 let lastAcceptedAt=-Infinity;
 /** Common checks; returns true when the request may proceed. Query parameters are ignored entirely. */
 const guard=(req:Request,res:Response)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.removeHeader('Access-Control-Allow-Origin');
  if(!peerAllowed(req.socket.remoteAddress)){res.status(403).json({ok:false,error:'Use the Stream Deck over Tailscale or localhost'});return false;}
  const expected=options.token()?.trim();
  if(!expected){res.status(503).json({ok:false,error:'Stream Deck token is not configured'});return false;}
  if(!tokenMatches(expected,req.headers['x-streamdeck-token'])){res.status(401).json({ok:false,error:'Invalid Stream Deck token'});return false;}
  return true;
 };
 /** An error may carry statusCode (e.g. 503 'Native operator is initializing'). */
 const fail=(res:Response,error:unknown)=>{const e=error as {message?:string;statusCode?:number},code=Number.isInteger(e?.statusCode)&&e.statusCode!>=400&&e.statusCode!<600?e.statusCode!:500;res.status(code).json({ok:false,error:String(e?.message??error)});};
 app.get('/api/streamdeck/status',async(req,res)=>{
  if(!guard(req,res))return;
  try{res.json(await options.status());}catch(error){fail(res,error);}
 });
 app.post('/api/streamdeck/next',async(req,res)=>{
  if(!guard(req,res))return;
  // A double tap (or a plugin retry) within 800 ms of an accepted NEXT must not skip the following wait.
  if(now()-lastAcceptedAt<STREAMDECK_DEBOUNCE_MS)return res.status(409).json({ok:false,reason:'debounced'});
  try{
   const result=await options.next();
   if(!result.advanced)return res.status(409).json({ok:false,reason:result.reason??'not_waiting'});
   lastAcceptedAt=now();
   return res.json({ok:true,advanced:true,segment:result.segment});
  }catch(error){fail(res,error);}
 });
}

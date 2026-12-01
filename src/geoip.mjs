import {randomUUID} from 'node:crypto';
import {encode,decode,districtGrid,validPins} from './geo.mjs';
import {COUNTRY_ANCHORS,COUNTRY_ANCHOR_VERSION} from './vendor/country-anchors.mjs';
const READY=new Set(['CONNECTED','RESTORING','READY']);
export const REQUEST='/oz/geoip/v1/request', REPLY='/oz/geoip/v1/reply';
const error=(code,retryAfterMs=0)=>Object.assign(new Error('Geo-IP '+code),{code,retryAfterMs});
const errors=new Set(['invalid_request','unsupported_version','retain_not_allowed','qos_not_allowed','rate_limited','invalid_address','non_public_address','database_unavailable','address_not_found','lookup_failed','location_unavailable']);
const strings=['country_code','country_name','region_code','region','city','continent_code','continent_name','time_zone','database_version','provider','attribution','attribution_url','license_url'];
const numbers=['accuracy_radius_km','grid_radius_km'];
const stamp=s=>typeof s==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(s)&&Number.isFinite(Date.parse(s));
const nullableString=s=>s===null||typeof s==='string'&&s.length>0&&s.length<=2048;
export function validGeoIpResult(b,id){
  if(!b||Array.isArray(b)||b.v!=='oz-geoip-1'||b.kind!=='OZ_GEOIP_RESULT'||b.id!==id||typeof b.ok!=='boolean'||b.source!=='GEO-IP'||typeof b.pin_usable!=='boolean'||!stamp(b.resolved_at))return false;
  if(b.error!==null&&!errors.has(b.error)||b.ok!==(b.error===null)||![null,'connection','client'].includes(b.ip_source))return false;
  if(b.retry_after_seconds!==null&&(!Number.isInteger(b.retry_after_seconds)||b.retry_after_seconds<10)||b.error==='rate_limited'&&!(b.retry_after_seconds>=10))return false;
  if(strings.some(k=>!Object.hasOwn(b,k)||!nullableString(b[k]))||numbers.some(k=>!Object.hasOwn(b,k)||b[k]!==null&&(!Number.isFinite(b[k])||b[k]<0)))return false;
  if(![null,'DB-IP','MaxMind'].includes(b.provider)||b.database_built_at!==null&&!stamp(b.database_built_at))return false;
  if(b.regions!==null&&(!Array.isArray(b.regions)||b.regions.length>32||b.regions.some(r=>!r||Array.isArray(r)||!nullableString(r.code)||!nullableString(r.name))))return false;
  if(b.pin_usable){
    if(!b.ok||!Number.isFinite(b.latitude)||Math.abs(b.latitude)>90||!Number.isFinite(b.longitude)||Math.abs(b.longitude)>180||typeof b.geohash!=='string'||!/^[0-9bcdefghjkmnpqrstuvwxyz]{5}$/.test(b.geohash)||b.coordinate_representation!=='geohash_cell_center')return false;
    const cell=decode(b.geohash);if(Math.abs(cell.latitude-b.latitude)>0.00001||Math.abs(cell.longitude-b.longitude)>0.00001)return false;
  } else if(b.latitude!==null||b.longitude!==null||b.geohash!==null||b.coordinate_representation!==null||b.grid_radius_km!==null)return false;
  return true;
}
export function planFromGeoIp(body){
  let countryCode=typeof body.country_code==='string'?body.country_code.trim().toUpperCase():'';if(countryCode==='UK')countryCode='GB';
  if(!Object.hasOwn(COUNTRY_ANCHORS,countryCode))countryCode=null;
  let latitude,longitude,coordinateSource,representativePlace;
  if(body.pin_usable){({latitude,longitude}=decode(body.geohash));coordinateSource='geoip-cell-center';}
  else if(countryCode){[latitude,longitude,representativePlace]=COUNTRY_ANCHORS[countryCode];coordinateSource='country-representative';}
  else throw error('location_unavailable');
  const pins=districtGrid(latitude,longitude,countryCode);
  return {version:1,countryCode,country:body.country_name??null,approximate:true,coordinateSource,representativePlace:representativePlace??null,countryAnchorVersion:coordinateSource==='country-representative'?COUNTRY_ANCHOR_VERSION:null,ipSource:body.ip_source,provider:body.provider,resolvedAt:body.resolved_at,pins};
}
export async function lookupGeoIp(transport,server,{signal,timeoutMs=4000}={}){
  const id=randomUUID(),deadline=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(timeoutMs*2)]);
  const current=()=>transport.status().some(r=>r.id===server.id&&READY.has(r.state)&&r.generation===server.generation&&r.lastConnection===server.lastConnection);
  let release=()=>{},onMessage,onStatus,onAbort;
  const response=new Promise((resolve,reject)=>{
    onAbort=()=>reject(error(signal?.aborted?'cancelled':'timeout'));
    onStatus=()=>{if(!current())reject(error('connection_changed'));};
    onMessage=m=>{
      if(m.server!==server.id||m.topic!==REPLY||m.retain||!current()||m.generation!==undefined&&m.generation!==server.generation||m.connection!==undefined&&m.connection!==server.lastConnection||!m.payload||m.payload.length>16384)return;
      try{const b=JSON.parse(Buffer.from(m.payload).toString());if(!validGeoIpResult(b,id))return;if(!b.ok)reject(error(b.error,(b.retry_after_seconds||0)*1000));else resolve(planFromGeoIp(b));}catch(e){if(e.code==='location_unavailable')reject(e);}
    };
    transport.on('message',onMessage);transport.on('status',onStatus);deadline.addEventListener('abort',onAbort,{once:true});if(deadline.aborted)onAbort();
  });response.catch(()=>{});
  try{
    if(!current())throw error('connection_changed');
    release=transport.subscribe(REPLY,{qos:0,server:server.id,owner:`geoip:${id}`});
    await transport.waitForSubscription(REPLY,{server:server.id,timeoutMs,signal:deadline});
    if(!current())throw error('connection_changed');
    const sent=await transport.publish(REQUEST,JSON.stringify({v:'oz-geoip-1',id}),{qos:0,server:server.id,retain:false,timeoutMs,signal:deadline});
    if(sent.status!=='sent')throw error('transport_error');
    return await response;
  }finally{release();transport.off('message',onMessage);transport.off('status',onStatus);deadline.removeEventListener('abort',onAbort);}
}
export class GeoIpBootstrap {
  constructor({transport,store,onPlan,enabled=true,lookup=lookupGeoIp,waits=[2000,4000,8000]}){
    Object.assign(this,{transport,store,onPlan,enabled,lookup,waits});this.running=false;this.attempted=new Set();this.state=enabled?'waiting-for-network':'disabled';this.onStatus=()=>this.kick();
    if(validPins(store.data.geoip?.pins))this.state='ready';
  }
  status(){const plan=this.store.data.geoip;return {state:this.state,reservedShard:'00000',pins:validPins(plan?.pins)?structuredClone(plan.pins):[],countryCode:plan?.countryCode??null,approximate:true,coordinateSource:plan?.coordinateSource??null,ipSource:plan?.ipSource??null,resolvedAt:plan?.resolvedAt??null,error:this.lastError??null};}
  start(){if(this.running||!this.enabled)return;this.running=true;this.transport.on('status',this.onStatus);this.kick();}
  kick(){
    if(!this.running||this.job||validPins(this.store.data.geoip?.pins))return;
    const server=this.transport.status().find(r=>READY.has(r.state));if(!server)return;
    const key=JSON.stringify([server.id,server.generation,server.lastConnection]);if(this.attempted.has(key)||Date.now()<(this.retryAt??0))return;
    this.attempted.add(key);if(this.attempted.size>64)this.attempted.delete(this.attempted.values().next().value);
    const abort=new AbortController();this.abort=abort;this.state='resolving';
    this.job=this.run(server,abort.signal).catch(e=>{if(!abort.signal.aborted){this.lastError=e.code||'lookup_failed';this.state='unavailable';}}).finally(()=>{this.job=null;if(this.running)this.kick();});
  }
  async run(server,signal){
    for(let i=0;i<this.waits.length;i++){
      signal.throwIfAborted();
      try{
        const plan=await this.lookup(this.transport,server,{signal,timeoutMs:this.waits[i]});signal.throwIfAborted();
        if(!validPins(plan?.pins))throw error('invalid_plan');
        // Persist the plan and all automatic Beacon changes via the discovery mutation queue.
        await this.onPlan(plan);this.state='ready';this.lastError=null;return;
      }catch(e){
        this.lastError=e.code||'lookup_failed';if(e.retryAfterMs){this.retryAt=Date.now()+e.retryAfterMs;throw e;}
        if(signal.aborted||e.code==='connection_changed'||i===this.waits.length-1)throw e;
      }
    }
  }
  async stop(){this.running=false;this.transport.off('status',this.onStatus);this.abort?.abort();await this.job;}
}

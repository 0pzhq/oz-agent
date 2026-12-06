import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {encode,decode,paths,districtGrid,validPins,geographyFor,beaconPaths,NO_GEO} from '../src/geo.mjs';
import {lookupGeoIp,validGeoIpResult,planFromGeoIp,GeoIpBootstrap,REQUEST,REPLY} from '../src/geoip.mjs';
import {AgentService} from '../src/service.mjs';
import {Discovery} from '../src/discovery.mjs';
import {signApproach} from '../src/peer-presence.mjs';
import {serve} from '../src/http.mjs';
import {createIdentity,signer} from '../src/identity.mjs';
import {topic,unsignedParticipation,signParticipation,decodeParticipation} from '../src/vendor/live-codec.mjs';

const topicId='oz:od:40040103000000000';
const chess=await topic('semantic',topicId,'Chess');
const participation={mode:'VIRTUAL',roles:['connecting'],relevants:[]};
const cell=decode(encode(32.0853,34.7818,5));
function response(id,{countryOnly=false,...overrides}={}){
  return {v:'oz-geoip-1',kind:'OZ_GEOIP_RESULT',id,ok:true,source:'GEO-IP',pin_usable:!countryOnly,error:null,ip_source:'connection',retry_after_seconds:null,resolved_at:new Date().toISOString(),country_code:'IL',country_name:'Israel',region_code:null,region:null,city:null,continent_code:null,continent_name:null,time_zone:null,database_version:'fixture',provider:'DB-IP',attribution:null,attribution_url:null,license_url:null,accuracy_radius_km:null,grid_radius_km:countryOnly?null:3,database_built_at:null,regions:null,latitude:countryOnly?null:cell.latitude,longitude:countryOnly?null:cell.longitude,geohash:countryOnly?null:cell.geohash,coordinate_representation:countryOnly?null:'geohash_cell_center',...overrides};
}
class Broker extends EventEmitter {
  constructor(){super();this.refs=new Map();this.sent=[];this.row={id:'test',state:'READY',generation:1,lastConnection:123};}
  status(){return [{...this.row,subscriptions:[...this.refs].map(([topic,owners])=>({topic,qos:0,status:'acknowledged',owners:[...owners]}))}];}
  subscribe(topic,{owner='lease-'+Math.random()}={}){let set=this.refs.get(topic);if(!set)this.refs.set(topic,set=new Set());set.add(owner);return ()=>{set.delete(owner);if(!set.size)this.refs.delete(topic);};}
  async waitForSubscription(topic){assert.ok(this.refs.has(topic));this.acked=true;}
  deliver(topic,body,overrides={}){this.emit('message',{server:'test',topic,payload:Buffer.from(JSON.stringify(body)),retain:false,qos:0,generation:this.row.generation,connection:this.row.lastConnection,...overrides});}
  async publish(topic,payload,options){const body=JSON.parse(payload);this.sent.push({topic,body,options});if(topic===REQUEST){assert.equal(this.acked,true);assert.equal(options.qos,0);assert.equal(options.retain,false);assert.deepEqual(Object.keys(body).sort(),['id','v']);this.reply?.(body.id);}return {server:'test',status:options.qos?'broker-acknowledged':'sent',qos:options.qos};}
  async start(){return this.status();}async stop(){this.row.state='STOPPED';this.emit('status',this.status());}
}
async function eventually(predicate){for(let i=0;i<300;i++){const value=await predicate();if(value)return value;await delay(10);}throw Error('Timed out');}
async function fixture(t){const transport=new Broker(),store={data:{personas:{p:{id:'p'},q:{id:'q'}},beacons:{},peers:{}},async save(){if(this.failSave)throw Error('Synthetic persistence failure');this.saved=structuredClone(this.data);}};const catalog={get:id=>id===topicId?chess:null};const privateClient={approachMaterial:async({identity,event,path})=>signApproach(event,path,identity.publicKey,'',await signer(identity))};const discovery=new Discovery({store,catalog,transport,privateClient});await discovery.start();t.after(()=>discovery.stop());return {transport,store,discovery};}
async function create(f,input={}){return f.discovery.create({personaId:'p',topicId,participation,...input});}
async function drain(f){await delay(10);await Promise.allSettled([...f.discovery.jobs.values()]);await f.discovery.incoming;}
const plan=()=>planFromGeoIp(response('fixture'));

test('002 reserved scope is exact and never uses 000 or 0000 ancestors',()=>{
  assert.deepEqual(paths(NO_GEO,chess.hash),[`/oz/geohash/00000/${chess.hash}`]);
  for(const mode of [undefined,'auto','none']){const row={...geographyFor(mode?{geoMode:mode}:{}),topic:chess};assert.deepEqual(beaconPaths(row),paths(NO_GEO,chess.hash));assert.equal(row.latitude,null);}
  assert.throws(()=>geographyFor({latitude:-90,longitude:-180,precision:5}),{code:'INVALID_GEOGRAPHY'});
  assert.throws(()=>geographyFor({geoMode:'none',latitude:0,longitude:0,precision:3}),{code:'INVALID_GEOGRAPHY'});
  assert.throws(()=>geographyFor({latitude:0}),{code:'INVALID_GEOGRAPHY'});
});
test('002 exact four-cell grid stays distinct and adjacent at ordinary, polar and antimeridian coordinates',()=>{
  for(const [lat,lon] of [[32.0853,34.7818],[0,0],[-90,-180],[90,180],[80,-179.999],[-80,179.999]]){
    const pins=districtGrid(lat,lon,'IL');assert(validPins(pins));assert.deepEqual(pins.map(p=>p.name),['IL-1','IL-2','IL-3','IL-4']);
    const [nw,ne,sw,se]=pins;assert.equal(nw.latitude,ne.latitude);assert.equal(sw.latitude,se.latitude);assert.equal(nw.longitude,sw.longitude);assert.equal(ne.longitude,se.longitude);assert.equal(nw.latitude-sw.latitude,180/128);assert.equal(((ne.longitude-nw.longitude)+360)%360,360/256);assert(pins.some(p=>p.geohash===encode(Math.max(-90+1e-9,Math.min(90-1e-9,lat)),((lon+180)%360+360)%360-180,3)));
  }
});
test('002 authentic contract: complete and country-only replies, malformed geometry rejected',()=>{
  const id='fixture',full=response(id),country=response(id,{countryOnly:true});assert(validGeoIpResult(full,id));assert(validGeoIpResult(country,id));assert(!validGeoIpResult({...full,latitude:full.latitude+1},id));assert(!validGeoIpResult(full,'other'));assert(!validGeoIpResult({...country,latitude:0},id));assert.equal(planFromGeoIp(full).coordinateSource,'geoip-cell-center');const fallback=planFromGeoIp(country);assert(validPins(fallback.pins));assert.equal(fallback.coordinateSource,'country-representative');assert(fallback.representativePlace);assert.throws(()=>planFromGeoIp({...country,country_code:null}),{code:'location_unavailable'});
});
test('002 MQTT bootstrap waits for SUBACK, correlates exact reply and releases lease',async()=>{
  const transport=new Broker();transport.reply=id=>{transport.deliver(REPLY,response('other'));transport.deliver(REPLY,response(id),{retain:true});transport.deliver(REPLY,response(id),{generation:0});transport.deliver(REPLY,response(id),{server:'other'});transport.deliver(REPLY,response(id));};
  const result=await lookupGeoIp(transport,transport.status()[0]);assert(validPins(result.pins));assert.equal(transport.sent.length,1);assert.equal(transport.refs.size,0);assert.equal(transport.listenerCount('message'),0);assert.equal(transport.listenerCount('status'),0);
});
test('002 cancelled lookup ignores late replies and releases resources',async()=>{
  const transport=new Broker(),abort=new AbortController();let id;transport.reply=value=>{id=value;abort.abort();};await assert.rejects(lookupGeoIp(transport,transport.status()[0],{signal:abort.signal}),{code:'cancelled'});transport.deliver(REPLY,response(id));assert.equal(transport.refs.size,0);assert.equal(transport.listenerCount('message'),0);
});
test('002 GeoIP plan migrates only auto Beacons, withdraws 00000, maintains explicit and none',async t=>{
  const f=await fixture(t);const auto=await create(f),none=await create(f,{personaId:'q',geoMode:'none'}),explicit=await create(f,{latitude:52.52,longitude:13.405,precision:6});await drain(f);
  assert.equal(auto.geography.reserved,true);assert.equal(none.geography.reserved,true);const offset=f.transport.sent.length;await f.discovery.applyGeoIpPlan(plan());await eventually(()=>f.discovery.get(auto.id).status==='published');await drain(f);
  const migrated=f.discovery.get(auto.id);assert.equal(migrated.revision,2);assert.equal(migrated.token,auto.token);assert.equal(migrated.geography.cells.length,4);assert.equal(migrated.latitude,null);assert.equal(f.discovery.get(none.id).geohash,NO_GEO);assert.equal(f.discovery.get(explicit.id).revision,1);
  const packets=f.transport.sent.slice(offset).filter(p=>p.body.kind==='participant'&&p.body.token===auto.token);assert(packets.some(p=>p.body.action==='withdraw'&&p.body.prefix===NO_GEO));assert.deepEqual(new Set(packets.filter(p=>p.body.action==='upsert').map(p=>p.body.prefix)),new Set(plan().pins.map(p=>p.geohash)));for(const p of packets)assert(await decodeParticipation(Buffer.from(JSON.stringify(p.body)),p.topic,false));assert.equal(f.transport.refs.get(paths(NO_GEO,chess.hash)[0]).size,1);
  const again=await create(f);assert.equal(again.geography.cells.length,4);await f.discovery.update(auto.id,{geoMode:'none'});await drain(f);assert.equal(f.discovery.get(auto.id).geography.reserved,true);await f.discovery.remove(auto.id);await drain(f);assert.equal(f.discovery.get(auto.id).intended,false);assert.equal(f.store.saved.geoip.pins.length,4);
});
test('002 reserved peer receipts cannot be seen through a physical-only Beacon',async t=>{
  const f=await fixture(t);await create(f,{geoMode:'none'});await create(f,{personaId:'q',latitude:-89,longitude:-179,precision:3});await drain(f);
  const identity=await createIdentity(),at=Date.now();const e=await signParticipation(unsignedParticipation(chess,participation,identity,NO_GEO,1,1,at,at+45000,'upsert'),await signer(identity));f.transport.deliver(paths(NO_GEO,chess.hash)[0],e);await drain(f);assert.equal(f.discovery.peers('p').length,1);assert.equal(f.discovery.peers('q').length,0);
});
test('002 failed plan commit leaves reserved intent and lease intact',async t=>{
  const f=await fixture(t);const row=await create(f);await drain(f);f.store.failSave=true;await assert.rejects(f.discovery.applyGeoIpPlan(plan()),/Synthetic persistence failure/);f.store.failSave=false;assert.equal(f.discovery.get(row.id).revision,1);assert.equal(f.discovery.get(row.id).geohash,NO_GEO);assert.equal(f.store.data.geoip,undefined);assert(f.transport.refs.has(paths(NO_GEO,chess.hash)[0]));
});
test('002 background bootstrap runs only once after durable success',async()=>{
  const transport=new Broker(),store={data:{}};let calls=0;const bootstrap=new GeoIpBootstrap({transport,store,lookup:async()=>{calls++;return plan();},onPlan:async p=>{store.data.geoip=p;}});bootstrap.start();await eventually(()=>bootstrap.status().state==='ready');transport.row.generation++;transport.emit('status',transport.status());await delay(20);assert.equal(calls,1);await bootstrap.stop();assert.equal(transport.listenerCount('status'),0);
});
test('002 HTTP API exposes persistent Pins and restores auto and no-geo Beacons',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'oz002-geo-'));let svc,api;try{
    svc=await new AgentService({dataDir:dir,bundleRoot:resolve('.'),connect:false,geoip:false}).open();api=await serve(svc,{port:0});
    const req=async(path,method='GET',body)=>{const response=await fetch(api.url+path,{method,headers:{authorization:'Bearer '+svc.apiToken,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});assert(response.ok,await response.clone().text());return (await response.json()).result;};
    const p=await req('/v1/personas','POST',{name:'Geo qualification'});const auto=await req('/v1/beacons','POST',{personaId:p.id,topicId,participation}),none=await req('/v1/beacons','POST',{personaId:p.id,topicId,participation,geoMode:'none'});assert.equal(auto.geography.reserved,true);assert.equal((await req('/v1/geo')).pins.length,0);await svc.discovery.applyGeoIpPlan(plan());assert.equal((await req('/v1/geo')).pins.length,4);assert.equal((await req('/v1/beacons/'+auto.id)).geography.cells.length,4);assert.equal((await req('/v1/beacons/'+none.id)).geography.reserved,true);
    await api.close();api=null;await svc.close();svc=null;svc=await new AgentService({dataDir:dir,bundleRoot:resolve('.'),connect:false,geoip:false}).open();assert.deepEqual(svc.geoip.status().pins,plan().pins);assert.equal(svc.discovery.get(auto.id).token,auto.token);assert.equal(svc.discovery.get(auto.id).geography.cells.length,4);assert.equal(svc.discovery.get(none.id).geohash,NO_GEO);
  }finally{await api?.close();await svc?.close();await rm(dir,{recursive:true,force:true});}
});

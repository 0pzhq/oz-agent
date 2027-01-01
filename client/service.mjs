import { verifyApproach, bindsApproach } from './peer-presence.mjs';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { StateStore, atomicWrite } from './store.mjs';
import { Transport, createInstallationIdentity, healthRequest } from './transport.mjs';
import { Catalog } from './catalog.mjs';
import { Discovery } from './discovery.mjs';
import { ProtocolClock } from './protocol-clock.mjs';
import { TopicRooms } from './room.mjs';
import { People } from './people.mjs';
import { PRESENCE_KEY, verifyRecord } from './persona-record.mjs';
import { PrivateClient } from './private.mjs';
import { MemoryClient } from './memory.mjs';
import { AgentError, requireThat, onlyKeys, safeText } from './errors.mjs';
import { newId, sealBackup, openBackup, validateIdentity, sha256 } from './identity.mjs';
import { encode as encodeGeohash, autoGeography, NO_GEO, geographyFor, beaconPaths } from './geo.mjs';
import { GeoIpBootstrap } from './geoip.mjs';
import { AI_ONLY_MESSAGE, isAllowedGender } from './participant-kind.mjs';
import { validExpression, validAuthoredExpression, decodeParticipation, verifySignature, ROLES } from './vendor/live-codec.mjs';

export const RELEASE = 'OZ-AGENT-003';
export const DEFAULT_SERVERS = [{id:'oz001',url:'wss://oz001.mooo.com/mqtt',admission:'https://oz001.mooo.com/admission/v1/challenge',health:'https://oz001.mooo.com/health/v1'}];
export const DEFAULT_CATALOG = 'https://raw.githubusercontent.com/0pzhq/oz-agent/26c606c642f1e3075b94025d6eff52ec4fbd2bf5/catalog/mainstream.json.gz';
const LEGACY_CATALOG = 'https://0pzhq.github.io/taxonomy/mainstream.json';
const clone = value => structuredClone(value);

export class AgentService extends EventEmitter {
  constructor({dataDir,bundleRoot,servers=DEFAULT_SERVERS,catalogUrl=DEFAULT_CATALOG,transport,privateClient,connect=true,catalogFetchImpl,refreshCatalog=connect,geoip=true,geoIpLookup}={}) {
    super();
    // Old configuration files may retain the former default, now removed.
    // Map only that exact URL to the pinned replacement, never arbitrary URLs.
    if(catalogUrl===LEGACY_CATALOG)catalogUrl=DEFAULT_CATALOG;
    Object.assign(this,{dataDir,bundleRoot,servers,catalogUrl,catalogFetchImpl,refreshCatalog,providedTransport:transport,providedPrivate:privateClient,connectOnStart:connect,geoipEnabled:geoip,geoIpLookup});
    this.startedAt=Date.now();this.stopping=false;this.serial=Promise.resolve();this.lastError=null;
  }
  async open() {
    requireThat(this.catalogUrl===DEFAULT_CATALOG,'INVALID_CATALOG_URL','Use the published MAINSTREAM English catalog URL in config.');
    this.store=await new StateStore(this.dataDir).open();
    try {
      if(!this.store.data.installation){this.store.data.installation=await createInstallationIdentity();await this.store.save();}
      this.apiToken=await this.loadToken();
      this.catalog=new Catalog({url:this.catalogUrl,cacheDir:join(this.dataDir,'catalog'),bundledPath:join(this.bundleRoot,'catalog/mainstream.json.gz'),...(this.catalogFetchImpl?{fetchImpl:this.catalogFetchImpl}:{})});
      await this.catalog.load();
      // A release change must not renew participation outside the approved catalog.
      let retired = 0, changed = false;
      for (const row of Object.values(this.store.data.beacons)) {
        const canonical = this.catalog.get(row.topic?.key);
        // Scout routes are temporary. Never resume a worldwide search on restart.
        if (row.geoMode==='scout'&&row.intended) {
          row.intended=false;row.pendingWithdrawal=beaconPaths(row);row.revision++;row.removedAt=Date.now();
          changed=true;
        }
        if (canonical && canonical.id === row.topic?.key && canonical.hash === row.topic?.hash && [...(row.participation?.expression?.badges || []), ...(row.participation?.expression?.personaBadges || [])].every(badge => this.catalog.get(badge.topic)?.id === badge.topic)) continue;
        if (row.intended) {
          row.pendingWithdrawal = [...new Set([...(row.pendingWithdrawal || []), ...beaconPaths(row)])];
          row.revision++; row.updatedAt = Date.now(); row.removedAt = row.updatedAt; retired++;
        }
        if (row.intended || row.restored) changed = true;
        row.intended = false; row.restored = false;
      }
      if (changed) await this.store.save();
      this.clock=new ProtocolClock({requestFactory:healthRequest});
      const time={now:()=>this.clock.now(),usable:()=>this.clock.usable()};
      this.transport=this.providedTransport||new Transport({servers:this.servers,installation:this.store.data.installation,clock:this.clock});
      if(!this.providedTransport)this.clock.start(this.transport,this.servers);
      this.private=this.providedPrivate||new PrivateClient({
        transport:this.transport,state:this.store.data.private,save:()=>this.store.save(),...time,
        getPersona:id=>this.store.data.personas[id],
        resolveTarget:(owner,id)=>this.contact(owner,id),
        canGroup:(owner,key)=>key===PRESENCE_KEY?this.people.view(owner).enabled:
          Object.values(this.store.data.beacons).some(row=>row.personaId===owner&&row.topic.key===key&&
            row.grouped&&row.participation.expression?.name&&this.discovery.channels.eligible(row)),
        isOriginCurrent:(owner,route,origin)=>this.discovery.isOriginCurrent(owner,route,origin)||this.people.admits(owner,route,origin),
        admitOrigin:(owner,route,origin)=>origin?.key===PRESENCE_KEY?
          this.people.admits(owner,route,origin)||undefined:this.discovery.admitOrigin(owner,route,origin),
        verifyParticipation:async(event,path,target)=>{
          if(event.key!==PRESENCE_KEY)return decodeParticipation(Buffer.from(JSON.stringify(event)),path,false,event.at);
          const proof=await verifyRecord(Buffer.from(JSON.stringify(target.record)),path,target.server,event.at);
          return !!proof?.event&&JSON.stringify(proof.event)===JSON.stringify(event);
        },
      });
      this.discovery=new Discovery({store:this.store,catalog:this.catalog,transport:this.transport,privateClient:this.private,...time});
      this.people=new People({discovery:this.discovery,clock:this.clock});
      this.rooms=new TopicRooms({discovery:this.discovery,clock:this.clock,people:this.people});
      this.geoip=new GeoIpBootstrap({transport:this.transport,store:this.store,enabled:this.geoipEnabled,lookup:this.geoIpLookup,onPlan:plan=>this.discovery.applyGeoIpPlan(plan).then(()=>this.record({type:'geoip.ready',countryCode:plan.countryCode,pinCount:plan.pins.length}))});
      this.memory=new MemoryClient({transport:this.transport,...time,onRows:async(event,rows)=>{
        for(const row of rows){
          if(event.signal?.aborted)break;
          if(row?.source!==event.topic||row.packet?.kind!=='participant'||row.packet?.at!==row.at||row.at>time.now()+5000||row.expires<=time.now())continue;
          await this.discovery.observe({...event,payload:Buffer.from(JSON.stringify(row.packet))},{historical:true,expiry:row.expires});
        }
      }});
      this.discovery.on('event',event=>this.record(event));this.private.on('event',event=>this.record(event));
      for(const source of [this.discovery,this.private,this.transport])source.on('diagnostic',event=>{this.lastError={at:Date.now(),...event};this.emit('diagnostic',this.lastError);});
      const states=new Map();
      this.transport.on('status',rows=>{
        for(const row of rows){const key=`${row.state}/${row.generation}`;if(states.get(row.id)!==key){states.set(row.id,key);this.record({type:'network.state',server:row.id,state:row.state,generation:row.generation});}}
      });
      await this.private.start();await this.discovery.start();this.memory.start();this.geoip.start();
      if(this.connectOnStart)this.connectionTask=this.transport.start().catch(error=>{this.lastError={code:error.code,message:error.message,at:Date.now()};this.record({type:'network.unavailable',...this.lastError});});
      if(this.refreshCatalog){
        this.refreshTask=this.catalog.refresh().catch(error=>{this.record({type:'catalog.refresh-failed',message:error.message});});
        this.catalogTimer=setInterval(()=>{this.refreshTask=this.catalog.refresh().catch(error=>this.record({type:'catalog.refresh-failed',message:error.message}));},6*60*60*1000);this.catalogTimer.unref?.();
      }
      if(retired)this.record({type:'catalog.participation-retired',count:retired});
      this.record({type:'system.started',release:RELEASE});return this;
    } catch(error) { await this.close().catch(()=>{}); throw error; }
  }
  async loadToken() {
    const path=join(this.dataDir,'api-token');
    try {const token=(await readFile(path,'utf8')).trim();if(!/^[a-f0-9]{64}$/.test(token))throw new Error('Invalid local API token.');return token;}
    catch(error){if(error.code!=='ENOENT')throw error;const token=randomBytes(32).toString('hex');await atomicWrite(path,token+'\n');return token;}
  }
  mutate(work) { if(this.stopping)return Promise.reject(new AgentError('STOPPING','The service is stopping.',503));const next=this.serial.then(work);this.serial=next.catch(()=>{});return next; }
  record(event) {
    if(this.stopping)return;
    const row={...event,id:++this.store.data.eventSequence,at:Date.now()};
    this.store.data.events.push(row);if(this.store.data.events.length>2000)this.store.data.events.splice(0,this.store.data.events.length-2000);
    void this.store.save().catch(error=>{this.lastError={code:'PERSISTENCE_FAILED',message:error.message,at:Date.now()};this.emit('diagnostic',this.lastError);});this.emit('event',clone(row));
  }
  events(after=0,personaId) {
    requireThat(Number.isSafeInteger(after)&&after>=0,'INVALID_CURSOR','after must be a nonnegative event ID.');
    if(personaId)this.persona(personaId);
    const events=this.store.data.events,oldest=events[0]?.id??0;
    if(after&&after<oldest-1)throw new AgentError('EVENT_CURSOR_EXPIRED','The event cursor has expired. Read current objects and reconnect from oldestAvailable.',410,{oldestAvailable:oldest});
    return {events:events.filter(row=>row.id>after&&(!personaId||!row.personaId||row.personaId===personaId)).map(clone),cursor:this.store.data.eventSequence,oldestAvailable:oldest};
  }
  contact(owner,id){
    this.persona(owner);
    requireThat(typeof id==='string'&&/^[a-f0-9]{64}$/.test(id),'PEER_NOT_FOUND','Use the peer ID returned for this Persona.',404);
    return this.store.data.peers[id]?this.discovery.peer(owner,id):
      this.people.list(owner).find(row=>row.id===id)??this.discovery.peer(owner,id);
  }
  persona(id) {const row=Object.hasOwn(this.store.data.personas,id)&&this.store.data.personas[id];requireThat(row,'PERSONA_NOT_FOUND','Persona does not exist.',404);return clone(row);}
  personas() {return Object.values(this.store.data.personas).map(clone);}
  attributes(input={},legacy=false) {onlyKeys(input,['name','words','gender','age','traits','badges','personaBadges'],'attributes');requireThat(legacy||isAllowedGender(input.gender),'INVALID_ATTRIBUTES',AI_ONLY_MESSAGE);if(Object.keys(input).length)requireThat(validExpression(input)&&validAuthoredExpression(input),'INVALID_ATTRIBUTES','Persona attributes violate the existing OZ expression contract.');return clone(input);}
  async createPersona(input) {
    onlyKeys(input,['name','attributes']);requireThat(Object.keys(this.store.data.personas).length<32,'CAPACITY','This client supports up to 32 Personas.',409);
    const now=Date.now(),row={id:newId(),name:safeText(input.name,'name',256),attributes:this.attributes(input.attributes),createdAt:now,updatedAt:now};
    this.store.data.personas[row.id]=row;try{await this.store.save();}catch(error){delete this.store.data.personas[row.id];throw error;}this.record({type:'persona.created',personaId:row.id});return clone(row);
  }
  async updatePersona(id,input) {
    onlyKeys(input,['name','attributes']);const previous=this.store.data.personas[id],row=this.persona(id);
    if(input.name!==undefined)row.name=safeText(input.name,'name',256);if(input.attributes!==undefined)row.attributes=this.attributes(input.attributes);
    row.updatedAt=Date.now();this.store.data.personas[id]=row;try{await this.store.save();}catch(error){this.store.data.personas[id]=previous;throw error;}this.record({type:'persona.updated',personaId:id});return clone(row);
  }
  async deletePersona(id) {
    this.persona(id);
    for(const beacon of this.discovery.list(id))await this.discovery.remove(beacon.id);
    for(const place of this.people.places(id))await this.people.leave(place.id);
    if(typeof this.private.forgetPersona!=='function')throw new AgentError('PERSONA_IN_USE','Remove private relationships before deleting this Persona.',409);
    await this.private.forgetPersona(id);
    delete this.store.data.presence[id];
    delete this.store.data.personas[id];
    for(const [key,row] of Object.entries(this.store.data.peers))if(row.personaId===id)delete this.store.data.peers[key];
    // Tombstoned Beacons retain only the signing material needed for offline withdrawals.
    for(const row of Object.values(this.store.data.beacons))if(row.personaId===id)row.participation={mode:'VIRTUAL',roles:[],relevants:[]};
    await this.store.save();this.record({type:'persona.deleted',personaId:id});return {id,deleted:true};
  }
  async exportPersona(id,passphrase) {
    const persona=this.persona(id);
    const privateState=await this.private.exportPersona(id);
    const payload={schema:1,product:RELEASE,exportedAt:Date.now(),persona,beacons:Object.values(this.store.data.beacons).filter(row=>row.personaId===id),peers:Object.values(this.store.data.peers).filter(row=>row.personaId===id),private:privateState,presenceIdentity:this.store.data.presence[id]?.identity};
    return sealBackup(payload,passphrase);
  }
  async importPersona(envelope,passphrase) {
    const backup=await openBackup(envelope,passphrase),raw=backup?.persona;
    const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    const time=value=>Number.isSafeInteger(value)&&value>=0;
    requireThat(backup?.schema===1&&[RELEASE,'OZ-AGENT-002','OZ-AGENT-001'].includes(backup.product)&&raw&&uuid.test(raw.id)&&Array.isArray(backup.beacons)&&Array.isArray(backup.peers),'INVALID_BACKUP','Invalid Persona backup.');
    requireThat(!this.store.data.personas[raw.id],'PERSONA_EXISTS','That Persona already exists in this client; restore into a separate data directory.',409);
    requireThat(Object.keys(this.store.data.personas).length<32&&backup.beacons.length<=256&&backup.peers.length<=4096&&Object.keys(this.store.data.peers).length+backup.peers.length<=4096,'CAPACITY','Backup exceeds client capacity.',409);
    requireThat(time(raw.createdAt)&&time(raw.updatedAt),'INVALID_BACKUP','Invalid Persona timestamps.');
    const persona={id:raw.id,name:safeText(raw.name,'name',256),attributes:this.attributes(raw.attributes,true),createdAt:raw.createdAt,updatedAt:raw.updatedAt};
    const beacons=[],ids=new Set(),tokens=new Set(Object.values(this.store.data.presence).map(c=>c.identity.token));
    let presence;
    if(backup.presenceIdentity!==undefined){
      const key=backup.presenceIdentity;
      await validateIdentity(key);
      requireThat(!tokens.has(key.token)&&!Object.values(this.store.data.beacons).some(b=>b.identity.token===key.token),
        'INVALID_BACKUP','Duplicate presence identity.');
      tokens.add(key.token);
      // Preserve address continuity without granting area publication on restore.
      presence={identity:{token:key.token,publicKey:key.publicKey,privateKeyJwk:key.privateKeyJwk},name:persona.name,beacons:[],art:{}};
    }
    for(const row of backup.beacons){
      requireThat(row&&row.personaId===persona.id&&!this.store.data.beacons[row.id]&&uuid.test(row.id)&&!ids.has(row.id),'INVALID_BACKUP','Beacon owner or identity conflict.');ids.add(row.id);
      const canonical=this.catalog.get(row.topic?.key);requireThat(canonical&&canonical.id===row.topic.key&&canonical.hash===row.topic.hash&&row.topic.source==='semantic','INVALID_BACKUP','Backup Topic is absent from this MAINSTREAM.');
      let geography;
      const mode=row.geoMode??'explicit';
      if(mode==='explicit'){
        const geohash=encodeGeohash(row.latitude,row.longitude,row.precision);
        requireThat(geohash===row.geohash,'INVALID_BACKUP','Invalid Beacon coordinates.');
        geography={geoMode:mode,latitude:row.latitude,longitude:row.longitude,precision:row.precision,geohash};
      }else if(mode==='semantic'||mode==='scout'){
        geography=geographyFor({geoMode:mode,[mode]:row[mode]});
        requireThat(row.geohash===geography.geohash&&row.precision===geography.precision&&
          row.latitude===null&&row.longitude===null&&(mode!=='scout'||row.participation?.mode==='VIRTUAL'),
          'INVALID_BACKUP','Inconsistent Pin geography.');
      }else{
        const hashes=row.geohashes;
        const noGeo=Array.isArray(hashes)&&hashes.length===1&&hashes[0]===NO_GEO&&row.precision===5;
        const district=mode==='auto'&&Array.isArray(hashes)&&hashes.length===4&&new Set(hashes).size===4&&hashes.every(h=>typeof h==='string'&&/^[0-9bcdefghjkmnpqrstuvwxyz]{3}$/.test(h))&&row.precision===3;
        requireThat(['auto','none'].includes(mode)&&(noGeo||district)&&row.latitude===null&&row.longitude===null&&row.geohash===hashes[0],'INVALID_BACKUP','Invalid automatic or reserved Beacon geography.');
        geography={geoMode:mode,latitude:null,longitude:null,precision:row.precision,geohash:row.geohash,geohashes:[...hashes]};
      }
      requireThat(typeof row.grouped==='boolean'&&time(row.createdAt)&&time(row.updatedAt),'INVALID_BACKUP','Invalid Beacon geography or metadata.');
      const topic={source:'semantic',key:canonical.key,hash:canonical.hash,label:canonical.label};
      const participation=this.discovery.participation(row.participation,topic);await validateIdentity(row.identity);
      requireThat(!tokens.has(row.identity.token)&&!Object.values(this.store.data.beacons).some(existing=>existing.identity.token===row.identity.token),'INVALID_BACKUP','Duplicate participation identity.');tokens.add(row.identity.token);
      requireThat(Number.isSafeInteger(row.revision)&&row.revision>0&&Number.isSafeInteger(row.sequence)&&row.sequence>=0,'INVALID_BACKUP','Invalid Beacon replay counters.');
      beacons.push({id:row.id,personaId:persona.id,topic,...geography,participation,grouped:row.grouped,identity:clone(row.identity),revision:row.revision,sequence:row.sequence,createdAt:row.createdAt,updatedAt:row.updatedAt,intended:false,pendingWithdrawal:[],restored:true,lastPublications:{}});
    }
    const peers=[],peerIds=new Set();
    for(const row of backup.peers){
      requireThat(row&&row.personaId===persona.id&&typeof row.id==='string'&&!this.store.data.peers[row.id]&&!peerIds.has(row.id)&&row.sources&&typeof row.sources==='object'&&!Array.isArray(row.sources),'INVALID_BACKUP','Invalid peer ownership or identity.');peerIds.add(row.id);
      const sources={};let maxRevision=0,maxSequence=0;
      for(const [path,source] of Object.entries(row.sources)){
        requireThat(source&&typeof source.server==='string'&&time(source.seenAt)&&typeof source.historical==='boolean'&&time(source.expiry)&&time(source.event?.at),'INVALID_BACKUP','Invalid peer source.');
        const event=await decodeParticipation(new TextEncoder().encode(JSON.stringify(source.event)),path,false,source.event.at);
        requireThat(event?.kind==='participant'&&event.source==='semantic'&&this.catalog.get(event.key)?.hash===event.hash&&row.id===sha256(JSON.stringify([persona.id,event.source,event.key,event.token])),'INVALID_BACKUP','Peer signature or Topic binding failed.');
        if(event.intro?.group){
          const material=new TextEncoder().encode(JSON.stringify(['oz-address-1',event.publicKey,event.intro.box,event.key,event.revision,event.intro.group]));
          requireThat(await verifySignature(event.intro.group,event.intro.groupSig,material),'INVALID_BACKUP','Peer presentation proof failed.');
        }
        if(source.proof!==undefined)requireThat(bindsApproach(source.proof,event,path)&&await verifyApproach(source.proof,path,event.at),'INVALID_BACKUP','Peer approach proof failed.');
        sources[path]={event,server:source.server,seenAt:source.seenAt,historical:source.historical,expiry:source.expiry,...(source.proof?{proof:source.proof}:{})};
        maxRevision=Math.max(maxRevision,event.revision);maxSequence=Math.max(maxSequence,event.sequence);
      }
      requireThat(Object.keys(sources).length>0&&Object.keys(sources).length<=4&&sources[row.path]&&time(row.firstSeen)&&time(row.lastSeen)&&typeof row.withdrawn==='boolean'&&typeof row.peerKey==='string'&&row.peerKey.length<=1024&&typeof row.groupId==='string'&&row.groupId.length<=128,'INVALID_BACKUP','Invalid peer context.');
      const selected=sources[row.path];
      const group=selected.event.intro?.group||selected.proof?.group;
      const groupId=group?'persona:'+sha256(Buffer.from(group,'hex')):'';
      const peerKey=groupId||'scope:'+JSON.stringify([selected.event.kind,selected.event.source,selected.event.key,selected.event.token]);
      const watermark=row.watermark??{revision:maxRevision,sequence:maxSequence};
      requireThat(Number.isSafeInteger(watermark.revision)&&watermark.revision>=maxRevision&&Number.isSafeInteger(watermark.sequence)&&watermark.sequence>=maxSequence,'INVALID_BACKUP','Invalid peer replay watermark.');
      peers.push({id:row.id,personaId:persona.id,peerKey,groupId,event:selected.event,path:row.path,server:selected.server,sources,withdrawn:row.withdrawn,firstSeen:row.firstSeen,lastSeen:row.lastSeen,watermark});
    }
    requireThat(typeof this.private.importPersona==='function','IMPORT_UNAVAILABLE','Private Persona restore is unavailable.',503);
    const privateSnapshot=await this.private.importPersona(persona.id,backup.private,{validateOnly:true});
    // Stage the complete owned state before private import performs its atomic save.
    this.store.data.personas[persona.id]=persona;
    if(presence)this.store.data.presence[persona.id]=presence;
    for(const row of beacons)this.store.data.beacons[row.id]=row;
    for(const row of peers)this.store.data.peers[row.id]=row;
    try {await this.private.importPersona(persona.id,privateSnapshot);}
    catch(error){
      delete this.store.data.presence[persona.id];delete this.store.data.personas[persona.id];for(const row of beacons)delete this.store.data.beacons[row.id];for(const row of peers)delete this.store.data.peers[row.id];
      await this.private.forgetPersona(persona.id).catch(()=>{});throw error;
    }
    this.record({type:'persona.imported',personaId:persona.id});return {...this.persona(persona.id),restoredBeacons:beacons.map(row=>row.id),participation:'paused'};
  }
  async resumeBeacon(id) {
    return this.discovery.mutate(async()=>{
      const row=this.store.data.beacons[id];requireThat(row?.restored&&!row.intended,'BEACON_NOT_RESTORED','Only an inactive imported Beacon can be resumed.',409);this.persona(row.personaId);
      const canonical=this.catalog.get(row.topic?.key);requireThat(canonical?.id===row.topic.key&&canonical.hash===row.topic.hash,'TOPIC_NOT_FOUND','Beacon Topic is not in the active catalog.',404);
      requireThat(Object.values(this.store.data.beacons).filter(beacon=>beacon.intended).length<this.discovery.maxBeacons,'CAPACITY','Beacon capacity reached.',409);
      const next={...row,...(row.geoMode==='auto'?autoGeography(this.store.data.geoip?.pins):{}),intended:true,restored:false,revision:row.revision+1,updatedAt:Date.now()};
      await this.discovery.commitBeacon(next,row);this.discovery.reconcile();void this.discovery.tick();this.record({type:'beacon.resumed',personaId:row.personaId,beaconId:id});return this.discovery.get(id);
    });
  }
  status() {
    const network=this.transport.status();
    return {release:RELEASE,version:'0.4.0',protocol:'OZ-052',startedAt:this.startedAt,uptimeSeconds:Math.floor((Date.now()-this.startedAt)/1000),network,clock:this.clock.status(),connected:network.some(row=>['READY','CONNECTED','RESTORING'].includes(row.state)),catalog:this.catalog.status(),personas:Object.keys(this.store.data.personas).length,beacons:Object.values(this.store.data.beacons).filter(row=>row.intended).length,memory:this.memory.status(),geo:this.geoip.status(),lastError:this.lastError,capabilities:{network:true,catalog:true,personas:true,geoPrecisions:[3,4,5,6],geoModes:['explicit','auto','none','semantic','scout'],people:true,places:true,topicActivity:true,rooms:true,privateActions:true,reservedGeoShard:NO_GEO,beacons:true,peers:true,introductions:true,messaging:true,events:true,roles:ROLES},eventCursor:this.store.data.eventSequence};
  }
  close() {
    if(this.closingTask)return this.closingTask;this.stopping=true;clearInterval(this.catalogTimer);
    return this.closingTask=(async()=>{
      const failures=[];await this.serial;
      for(const controller of [this.geoip,this.memory,this.rooms,this.people,this.discovery,this.private,this.clock,this.transport])try{await controller?.stop();}catch(error){failures.push(error);}
      try{await this.store?.save();}catch(error){failures.push(error);}finally{await this.store?.close();}
      if(failures.length)throw new AggregateError(failures,'Service shutdown encountered an error.');
    })();
  }
}

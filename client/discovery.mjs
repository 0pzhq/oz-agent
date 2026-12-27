import { EventEmitter } from 'node:events';
import { PRESENCE_VERSION, APPROACH_VERSION, exactPath, basePath, physicalBase, signTopicPresence, verifyTopicPresenceEnvelope, verifyApproach, bindsApproach } from './peer-presence.mjs';
import { geographyFor, geographyView, beaconPaths, autoGeography, validPins, parseRoute } from './geo.mjs';
import { newId, createIdentity, signer, sha256 } from './identity.mjs';
import { AgentError, requireThat, onlyKeys, object } from './errors.mjs';
import { validDisclosure, validAuthoredExpression, unsignedParticipation, signParticipation, decodeParticipation } from './vendor/live-codec.mjs';
import { AI_KIND, AI_ONLY_MESSAGE, isAllowedGender, withAiKind } from './participant-kind.mjs';
import { AnnouncementTraffic } from './announcement-traffic.mjs';
import { DiscoveryTraffic } from './discovery-traffic.mjs';

const ONLINE_MS = 300000;
const READY = new Set(['READY','CONNECTED','RESTORING']);
const strip = row => { const {identity, pendingWithdrawal, lastPublications, legacyBases, ...publicRow} = row; return structuredClone({...publicRow,participantKind:AI_KIND,token:identity.token,publicKey:identity.publicKey}); };
const stable = value => Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value;
// The same renewal is signed separately for each ancestor. Signature bytes and
// the GEO prefix differ; the disclosed content and directed address must agree.
const renewalContent = event => {
  const {prefix,sig,...content}=event;
  if(content.intro){const {groupSig,...address}=content.intro;content.intro=address;}
  return JSON.stringify(stable(content));
};
const groupFor = (event,proof) => {const group=event?.intro?.group||proof?.group;return group?'persona:'+sha256(Buffer.from(group,'hex')):'';};
const subscriptionPaths=row=>[...new Set(beaconPaths(row).flatMap(path=>physicalBase(basePath(path))?[path,basePath(path)]:[path]))];
const proofKey=(server,path,sig)=>JSON.stringify([server,path,sig]);
const routeAck=(server,path)=>server.subscriptions?.some(s=>s.topic===path&&s.status==='acknowledged');
const dueAt=(previous,server,path,now)=>{const p=previous[server.id]?.[path];return !p||p.generation!==server.generation||p.connection!==server.lastConnection||p.nextAt<=now;};

export class Discovery extends EventEmitter {
  constructor({store,catalog,transport,privateClient,renewMs=15000,leaseMs=90000,now=Date.now,usable=()=>true,random=Math.random,maxBeacons=256,maxPeers=4096,traffic=new AnnouncementTraffic(),monotonic=()=>performance.now()}) {
    super(); Object.assign(this,{store,catalog,transport,privateClient,renewMs,leaseMs,maxBeacons,maxPeers,now,usable});
    this.channels=new DiscoveryTraffic(this,random);
    this.traffic=traffic;this.monotonic=monotonic;this.heard=new Map();
    this.leases=new Map();this.jobs=new Map();this.jobAborts=new Map();this.publications=new Map();this.running=false;this.incoming=Promise.resolve();
    this.publishing=0;this.waiting=[];
    this.mutations=Promise.resolve();this.pendingWrites=new Set();this.pendingProofs=new Map();this.withdrawals=new WeakMap();
    this.onMessage = message => {
      if(!this.running || !(parseRoute(message?.topic)||message?.topic?.startsWith('/oz/hello/')) || message.retain || !message.payload?.length || message.payload.length > 2*1024*1024)return;
      const reject=error=>this.emit('diagnostic',{code:'DISCOVERY_REJECTED',message:error.message});
      // HELLO and anonymous batches do not need signature verification. Keep
      // their bounded work independent of the authenticated receive queue.
      if(message.topic.startsWith('/oz/hello/')||message.payload[0]===91){
        void this.observe(message).catch(reject);
        return;
      }
      if(this.pendingIncoming>=256)return;
      this.pendingIncoming=(this.pendingIncoming||0)+1;
      this.incoming=this.incoming.then(()=>this.observe(message)).catch(reject).finally(()=>this.pendingIncoming--);
    };
    // subscribe() can report status synchronously. Run once after the lease
    // set is complete, never recursively while adjusting optional listeners.
    this.onStatus=()=>{
      if(!this.running||this.scheduled)return;
      this.scheduled=true;
      queueMicrotask(()=>{this.scheduled=false;void this.tick();});
    };
  }
  async start() {
    if(this.running)return;
    this.running=true;this.transport.on('message',this.onMessage);this.transport.on('status',this.onStatus);
    // Before collective batches, geographic subscribers could have seen a
    // Beacon's signed identity. Remember those audiences until withdrawal.
    for(const row of Object.values(this.store.data.beacons)){
      row.legacyBases??=row.sequence?[...new Set([...(row.pendingWithdrawal||[]),...(row.intended?beaconPaths(row):[])])]
        .filter(path=>physicalBase(basePath(path))):[];
    }
    this.reconcile();
    this.timer=setInterval(()=>void this.tick(),1000);this.timer.unref?.();
  }
  async stop() {
    this.running=false;clearInterval(this.timer);this.transport.off('message',this.onMessage);this.transport.off('status',this.onStatus);
    for(const abort of this.jobAborts.values())abort.abort();
    for(const releases of this.leases.values())for(const release of releases)release();this.leases.clear();
    await this.channels.clear();
    await this.mutations;await Promise.allSettled([...this.jobs.values()]);await this.incoming;this.pendingProofs.clear();this.heard.clear();
  }
  mutate(work) {
    const next=this.mutations.then(work);this.mutations=next.catch(()=>{});return next;
  }
  async commitBeacon(row,previous) {
    row.legacyBases??=[];
    this.pendingWrites.add(row.id);this.store.data.beacons[row.id]=row;
    this.jobAborts.get(row.id)?.abort();
    try {await this.store.save();}
    catch(error) {
      if(this.store.data.beacons[row.id]===row){if(previous)this.store.data.beacons[row.id]=previous;else delete this.store.data.beacons[row.id];}
      throw error;
    } finally {this.pendingWrites.delete(row.id);}
  }
  eligible(row) { const topic=this.catalog.get(row?.topic?.key);return !!topic&&topic.key===row.topic.key&&topic.hash===row.topic.hash&&this.eligibleBadges(row.participation?.expression); }
  eligibleBadges(expression) { return [...(expression?.badges||[]),...(expression?.personaBadges||[])].every(badge=>{const topic=this.catalog.get(badge.topic);return topic?.key===badge.topic;}); }
  persona(id) { const row=this.store.data.personas[id];requireThat(row,'PERSONA_NOT_FOUND','Persona does not exist.',404);return row; }
  get(id) { const row=this.store.data.beacons[id];requireThat(row,'BEACON_NOT_FOUND','Beacon does not exist.',404);return this.view(row); }
  list(personaId,{includeRemoved=false}={}) {
    if(personaId)this.persona(personaId);
    return Object.values(this.store.data.beacons).filter(row=>(!personaId||row.personaId===personaId)&&(includeRemoved||row.intended)).map(row=>this.view(row));
  }
  view(row) {
    const now=this.now(),published=this.publications.get(row.id)||{};
    const servers=this.transport.status();
    const ready=servers.filter(server=>READY.has(server.state));
    const coverage=servers.map(server=>({server:server.id,paths:beaconPaths(row).map(path=>{
      const receipt=published[server.id]?.[path];
      const sent=!!receipt&&this.usable()&&READY.has(server.state)&&routeAck(server,path)&&receipt.until>now&&
        receipt.generation===server.generation&&receipt.connection===server.lastConnection;
      return {path,sent,forwarded:sent&&receipt.forwarded===true,until:receipt?.until||0};
    })}));
    const sent=coverage.filter(server=>server.paths.every(path=>path.sent)).length;
    return {...strip(row),status:!row.intended?'removed':sent===servers.length&&sent?'published':sent?'partial':ready.length?'pending':'waiting-for-network',coverage,geography:geographyView(row)};
  }
  participation(input,topic) {
    onlyKeys(input,['mode','roles','relevants','expression'],'participation');
    const result={mode:input.mode===undefined?'BOTH':input.mode,roles:input.roles??[],relevants:input.relevants??[],...(input.expression!==undefined?{expression:input.expression}:{})};
    requireThat(isAllowedGender(result.expression?.gender),'INVALID_PARTICIPATION',AI_ONLY_MESSAGE);
    requireThat(validDisclosure(result)&&validAuthoredExpression(result.expression),'INVALID_PARTICIPATION','Participation must satisfy the existing OZ Role, expression, and disclosure contract.');
    requireThat(!result.expression?.badges||result.expression.badges[0].topic===topic.key,'INVALID_PARTICIPATION','A Topic badge must refer to this exact Topic.');
    requireThat(this.eligibleBadges(result.expression),'TOPIC_NOT_FOUND','A disclosed badge must resolve in MAINSTREAM.',404);
    return structuredClone(result);
  }
  async create(input) {
    return this.mutate(async()=>{
    onlyKeys(input,['personaId','topicId','latitude','longitude','precision','geoMode','semantic','scout','participation','grouped']);
    this.persona(input.personaId);
    const topic=this.catalog.get(input.topicId);requireThat(topic,'TOPIC_NOT_FOUND','Resolve a canonical Topic from MAINSTREAM before creating a Beacon.',404);
    const geography=geographyFor(input,this.store.data.geoip?.pins);
    const participation=this.participation(object(input.participation,'participation'),topic);
    requireThat(input.grouped===undefined||typeof input.grouped==='boolean','INVALID_INPUT','grouped must be boolean.');
    requireThat(Object.values(this.store.data.beacons).filter(row=>row.intended).length<this.maxBeacons,'CAPACITY','Beacon capacity reached.',409);
    requireThat(geography.geoMode!=='scout'||participation.mode==='VIRTUAL','INVALID_PARTICIPATION','Scout participation requires VIRTUAL mode.');
    const now=Date.now(),row={id:newId(),personaId:input.personaId,topic:{source:'semantic',key:topic.key,hash:topic.hash,label:topic.label},...geography,participation,grouped:input.grouped??true,identity:await createIdentity(),revision:1,sequence:0,createdAt:now,updatedAt:now,intended:true,pendingWithdrawal:[],lastPublications:{}};
    await this.commitBeacon(row);this.reconcile();this.emit('event',{type:'beacon.created',personaId:row.personaId,beaconId:row.id});void this.tick();return this.view(row);
    });
  }
  async update(id,input) {
    return this.mutate(async()=>{
    onlyKeys(input,['latitude','longitude','precision','geoMode','semantic','scout','participation','grouped']);
    const old=this.store.data.beacons[id];requireThat(old?.intended,'BEACON_NOT_FOUND','Active Beacon does not exist.',404);requireThat(this.eligible(old),'TOPIC_NOT_FOUND','Beacon Topic is not in the active catalog.',404);
    requireThat(input.grouped===undefined||typeof input.grouped==='boolean','INVALID_INPUT','grouped must be boolean.');
    const next={...old,...geographyFor(input,this.store.data.geoip?.pins,old),participation:input.participation===undefined?old.participation:this.participation(input.participation,old.topic),grouped:input.grouped??old.grouped,revision:old.revision+1,updatedAt:Date.now()};
    requireThat(next.geoMode!=='scout'||next.participation.mode==='VIRTUAL','INVALID_PARTICIPATION','Scout participation requires VIRTUAL mode.');
    if(next.geoMode!=='semantic')delete next.semantic;
    if(next.geoMode!=='scout')delete next.scout;
    if(!['auto','none'].includes(next.geoMode))delete next.geohashes;
    const desired=new Set(beaconPaths(next));
    next.pendingWithdrawal=[...new Set([...(old.pendingWithdrawal||[]),...beaconPaths(old)])].filter(path=>!desired.has(path));
    await this.commitBeacon(next,old);this.publications.delete(id);this.reconcile();this.emit('event',{type:'beacon.updated',personaId:next.personaId,beaconId:id});void this.tick();return this.view(next);
    });
  }
  async applyGeoIpPlan(plan) {
    return this.mutate(async()=>{
      requireThat(validPins(plan?.pins),'INVALID_GEOGRAPHY','Geo-IP must supply four distinct adjacent pins.');
      const previousPlan=this.store.data.geoip;
      if(validPins(previousPlan?.pins))return;
      const changes=[];
      for(const old of Object.values(this.store.data.beacons)){
        if(old.geoMode!=='auto'||!old.intended||!this.eligible(old))continue;
        const next={...old,...autoGeography(plan.pins),revision:old.revision+1,updatedAt:Date.now()};
        const desired=new Set(beaconPaths(next));
        next.pendingWithdrawal=[...new Set([...(old.pendingWithdrawal||[]),...beaconPaths(old)])].filter(path=>!desired.has(path));
        changes.push([old,next]);this.pendingWrites.add(old.id);this.jobAborts.get(old.id)?.abort();this.store.data.beacons[old.id]=next;
      }
      this.store.data.geoip=structuredClone(plan);
      try{await this.store.save();}
      catch(error){if(previousPlan===undefined)delete this.store.data.geoip;else this.store.data.geoip=previousPlan;for(const [old] of changes)this.store.data.beacons[old.id]=old;throw error;}
      finally{for(const [old] of changes)this.pendingWrites.delete(old.id);}
      for(const [old,next] of changes){this.publications.delete(old.id);this.emit('event',{type:'beacon.geo-resolved',personaId:old.personaId,beaconId:next.id});}
      this.reconcile();void this.tick();
    });
  }
  async remove(id) {
    return this.mutate(async()=>{
    const old=this.store.data.beacons[id];requireThat(old,'BEACON_NOT_FOUND','Beacon does not exist.',404);
    if(!old.intended)return this.view(old);
    const next={...old,intended:false,revision:old.revision+1,updatedAt:Date.now(),removedAt:Date.now(),pendingWithdrawal:[...new Set([...(old.pendingWithdrawal||[]),...beaconPaths(old)])]};
    await this.commitBeacon(next,old);this.publications.delete(id);this.reconcile();this.emit('event',{type:'beacon.removed',personaId:next.personaId,beaconId:id});void this.tick();return this.view(next);
    });
  }
  reconcile() {
    if(!this.running){for(const releases of this.leases.values())for(const release of releases)release();this.leases.clear();return;}
    for(const [id,releases] of this.leases){const row=this.store.data.beacons[id];if(!row?.intended||!this.eligible(row)||this.routeVersions?.get(id)!==beaconPaths(row).join('|')){for(const release of releases)release();this.leases.delete(id);}}
    this.routeVersions??=new Map();
    for(const row of Object.values(this.store.data.beacons))if(row.intended&&this.eligible(row)&&!this.leases.has(row.id)){
      this.leases.set(row.id,subscriptionPaths(row).map(path=>this.transport.subscribe(path,{qos:0,priority:physicalBase(path)?1:0})));this.routeVersions.set(row.id,beaconPaths(row).join('|'));
    }
  }
  heardArea(frame) {
    if(this.receipt(frame))this.channels.remoteArea(frame);
  }
  getTopicActivity(personaId) {
    this.persona(personaId);
    const paths=new Set();
    for(const row of Object.values(this.store.data.beacons))
      if(row.personaId===personaId&&this.channels.eligible(row))
        for(const path of beaconPaths(row))if(physicalBase(basePath(path)))paths.add(basePath(path));
    return this.channels.snapshot(paths);
  }
  async tick() {
    if(!this.running)return;
    const serverRows=this.transport.status().filter(server=>READY.has(server.state));
    this.traffic.observe(serverRows);
    const active=Object.values(this.store.data.beacons).filter(row=>this.channels.eligible(row)).map(row=>[row,beaconPaths(row)]);
    this.channels.reconcile(this.usable()?serverRows:[],active);
    if(!serverRows.length||!this.usable())return;
    for(const row of Object.values(this.store.data.beacons)){
      if(this.jobs.has(row.id)||this.pendingWrites.has(row.id))continue;
      if(!row.intended&&!row.pendingWithdrawal?.length)continue;
      const previous=this.publications.get(row.id)||{};
      const now=this.monotonic();
      const withdrawn=this.withdrawals.get(row);
      const due=row.pendingWithdrawal?.some(path=>serverRows.some(server=>!withdrawn?.get(path)?.has(server.id)))||row.intended&&this.eligible(row)&&serverRows.some(server=>beaconPaths(row).some(path=>{
        return routeAck(server,path)&&(dueAt(previous,server,path,now)||this.channels.requested(row,server.id,path));
      }));
      if(!due)continue;
      const abort=new AbortController();this.jobAborts.set(row.id,abort);
      const task=this.publish(row,serverRows,abort.signal).catch(error=>{this.emit('diagnostic',{code:error.code||'BEACON_PUBLISH',message:error.message,beaconId:row.id});}).finally(()=>{this.jobs.delete(row.id);this.jobAborts.delete(row.id);});
      this.jobs.set(row.id,task);
    }
  }
  async publish(row,servers,signal) {
    // Share the eight publisher slots between scheduled renewals, cleanup
    // and HELLO answers. A waiting job can lose authority before its turn.
    if(this.publishing>=8)await new Promise(resolve=>this.waiting.push(resolve));
    else this.publishing++;
    try{return await this.publishCurrent(row,servers,signal);}
    finally{
      const next=this.waiting.shift();
      if(next)next();else this.publishing--;
    }
  }
  async publishCurrent(row,servers,signal) {
    const current=()=>this.running&&this.usable()&&!signal?.aborted&&!this.pendingWrites.has(row.id)&&this.store.data.beacons[row.id]===row;
    const sameServer=server=>this.transport.status().some(actual=>actual.id===server.id&&READY.has(actual.state)&&actual.generation===server.generation&&actual.lastConnection===server.lastConnection);
    const removed=[...(row.pendingWithdrawal||[])];
    if(!current())return;
    const withdrawalSequence=removed.length?++row.sequence:0,sequence=row.intended?++row.sequence:row.sequence;
    await this.store.save();if(!current())return;
    const privateKey=await signer(row.identity),cache=new Map(),at=this.now();let address;
    const schedule=(server,route,deadline,success,until=0,forwarded=false)=>{
      if(!current()||!sameServer(server))return;
      const published=this.publications.get(row.id)||{};published[server.id]??={};
      const old=published[server.id][route],same=old?.generation===server.generation&&old?.connection===server.lastConnection;
      published[server.id][route]={at:success?at:(same?old.at:0),until:success?until:(same?old.until:0),generation:server.generation,connection:server.lastConnection,nextAt:deadline,forwarded:success?forwarded:!!(same&&old.forwarded)};
      this.publications.set(row.id,published);
    };
    const retry=(server,route)=>schedule(server,route,this.monotonic()+3000,false);
    const packet=async(path,action)=>{
      const key=action+path;if(cache.has(key))return cache.get(key);
      const result=(async()=>{
        const event=unsignedParticipation(row.topic,action==='withdraw'?row.participation:withAiKind(row.participation),row.identity,parseRoute(path).prefix,row.revision,action==='withdraw'?withdrawalSequence:sequence,at,at+this.leaseMs,action);
        if(action==='upsert'){
          address??=this.privateClient.addressMaterial({personaId:row.personaId,identity:row.identity,event,grouped:row.grouped});
          const intro=await address;if(!intro)throw Error('INTRO address unavailable');event.intro=intro;
        }
        return signParticipation(event,privateKey);
      })();cache.set(key,result);return result;
    };
    // Servers can return at different times. Keep a confirmed LEAVE per
    // broker and path for this revision, without repeating it on every tick.
    const withdrawn=this.withdrawals.get(row)??new Map();
    if(removed.length)this.withdrawals.set(row,withdrawn);
    for(const path of removed)if(!withdrawn.has(path))withdrawn.set(path,new Set());
    const submit=this.transport.publishConfirmed??this.transport.publish;
    for(const server of servers){
      if(!sameServer(server))continue;
      await Promise.all(removed.map(async path=>{
        if(!current()||withdrawn.get(path).has(server.id))return;
        const event=await packet(path,'withdraw');if(!current())return;
        if(!sameServer(server))return;
        try {
          const frames=[[path,JSON.stringify(event)]];
          if(row.legacyBases?.includes(path))
            frames.push([basePath(path),await signTopicPresence(event,[],event.until,privateKey)]);
          if(!current()||!sameServer(server))return;
          const receipts=await Promise.allSettled(frames.map(([topic,body])=>
            submit.call(this.transport,topic,body,{qos:0,retain:false,server:server.id,timeoutMs:4000,signal})));
          if(current()&&sameServer(server)&&receipts.every(r=>r.status==='fulfilled'&&
            r.value?.status==='sent'&&r.value.forwarded!==false))withdrawn.get(path).add(server.id);
        }catch{}
      }));
      if(!row.intended||!this.eligible(row))continue;
      // Publish only the signed, individually authorized Persona on an exact
      // route. Geographic bases now get anonymous batches from DiscoveryTraffic.
      await Promise.all(beaconPaths(row).map(async path=>{
        const ack=()=>this.transport.status().some(s=>s.id===server.id&&routeAck(s,path));
        if(!current()||!sameServer(server)||!ack())return;
        const previous=this.publications.get(row.id)||{},clock=this.monotonic();
        const regular=dueAt(previous,server,path,clock);
        if(!regular&&!this.channels.requested(row,server.id,path))return;
        const interval=this.channels.begin(row,server.id,path,regular);
        const deadline=regular?clock+interval:previous[server.id][path].nextAt;
        let event;
        try{event=await packet(path,'upsert');}catch(error){
          if(regular)retry(server,path);
          this.emit('diagnostic',{code:'APPROACH_UNAVAILABLE',message:error.message,beaconId:row.id});return;
        }
        const active=()=>current()&&sameServer(server)&&ack()&&event.until>this.now();
        if(!active())return;
        try{
          const result=await submit.call(this.transport,path,JSON.stringify(event),{qos:0,retain:false,server:server.id,timeoutMs:4000,signal});
          if(!active())return;
          if(result?.status!=='sent')throw Error('Participant was not submitted');
          // A HELLO answer does not move a scheduled renewal, even on failure.
          const next=regular&&result.forwarded===false?Math.min(deadline,this.monotonic()+3000):deadline;
          schedule(server,path,next,true,event.until,result.forwarded===true);
          row.lastPublications[path]={until:event.until,revision:row.revision};
        }catch{if(regular)retry(server,path);}
      }));
    }
    if(!current())return;
    const configured=this.transport.status();
    row.pendingWithdrawal=removed.filter(path=>!configured.length||configured.some(s=>!withdrawn.get(path).has(s.id)));
    row.legacyBases=(row.legacyBases||[]).filter(path=>!removed.includes(path)||row.pendingWithdrawal.includes(path));
    if(!row.pendingWithdrawal.length)this.withdrawals.delete(row);
    await this.store.save();
    if(row.intended)this.emit('event',{type:'beacon.published',personaId:row.personaId,beaconId:row.id,status:this.view(row).status});
  }
  authorized(personaId,event,path) {
    return Object.values(this.store.data.beacons).some(row=>row.intended&&this.eligible(row)&&!this.pendingWrites.has(row.id)&&row.personaId===personaId&&row.topic.source===event.source&&row.topic.key===event.key&&row.topic.hash===event.hash&&beaconPaths(row).includes(path));
  }
  admitOrigin(personaId,route,origin) {
    // Distinguish a superseded membership from an unrecognized origin. Only a
    // verified newer revision of this very membership authorizes a rejection.
    if(!Number.isSafeInteger(origin?.revision)||origin.revision<1)return;
    const row=Object.values(this.store.data.beacons).find(row=>row.personaId===personaId&&
      row.identity.publicKey===route?.sign&&row.identity.token===origin.token&&row.topic.key===origin.key&&this.channels.eligible(row));
    if(row&&row.revision>=origin.revision)return row.revision===origin.revision;
  }
  isOriginCurrent(personaId,route,origin) {
    return this.admitOrigin(personaId,route,origin)===true;
  }
  receipt(message) {
    if(!this.running||!this.usable()||message.signal?.aborted)return null;
    const server=this.transport.status().find(row=>row.id===message.server);
    if(!server||!READY.has(server.state)||!server.subscriptions?.some(sub=>sub.topic===message.topic&&sub.status==='acknowledged'))return null;
    if(message.generation!==undefined&&message.generation!==server.generation||message.connection!==undefined&&message.connection!==server.lastConnection)return null;
    return {generation:server.generation,connection:server.lastConnection};
  }
  async observeApproach(message,proof,current){
    if(!await verifyApproach(proof,message.topic,this.now())||!current()||proof.until<=this.now())return;
    // A proof is not presence. Store it only for an eligible exact Topic and
    // attach it only to the exact verified native signature on this server.
    const eligible=this.catalog.get(proof.key);
    if(!eligible||eligible.key!==proof.key||!Object.values(this.store.data.beacons).some(row=>row.intended&&this.eligible(row)&&!this.pendingWrites.has(row.id)&&row.topic.key===proof.key&&beaconPaths(row).includes(message.topic)))return;
    const key=proofKey(message.server,message.topic,proof.event);
    for(const [k,p] of this.pendingProofs)if(p.proof.until<=this.now())this.pendingProofs.delete(k);
    if(this.pendingProofs.size>=4096&&!this.pendingProofs.has(key))this.pendingProofs.delete(this.pendingProofs.keys().next().value);
    const receipt=this.receipt(message);if(!receipt)return;
    this.pendingProofs.set(key,{proof,...receipt});
    let changed=false;
    for(const row of Object.values(this.store.data.peers)){
      const source=row.sources?.[message.topic];
      if(!source||source.server!==message.server||source.generation!==receipt.generation||source.connection!==receipt.connection||source.historical||!this.authorized(row.personaId,source.event,message.topic)||!bindsApproach(proof,source.event,message.topic)||source.proof||row.watermark?.revision>source.event.revision||row.watermark?.sequence>source.event.sequence)continue;
      source.proof=proof;changed=true;
      if(row.path===message.topic){row.groupId=groupFor(source.event,proof);row.peerKey=row.groupId||row.peerKey;}
      this.emit('event',{type:'peer.updated',personaId:row.personaId,peerId:row.id,topicId:proof.key});
    }
    if(changed)await this.store.save();
  }
  async observe(message,{historical=false,expiry,presence}={}) {
    if(!message||message.retain||!message.payload?.length||message.payload.length>2*1024*1024)return;
    const receipt=this.receipt(message);if(!receipt)return;
    const current=()=>{const actual=this.receipt(message);return actual&&actual.generation===receipt.generation&&actual.connection===receipt.connection;};
    if(!historical){
      if(message.topic.startsWith('/oz/hello/')||message.payload[0]===91)return this.channels.receive(message);
      // Decode only the existing authenticated wire variants. Bare geographic
      // Topic ID announcements do not create a peer or contact permission.
      let envelope;try{envelope=JSON.parse(Buffer.from(message.payload).toString());}catch{return;}
      if(envelope?.v===APPROACH_VERSION)return this.observeApproach(message,envelope,current);
      if(envelope?.v===PRESENCE_VERSION){
        const peer=envelope.peer;if(!peer||typeof peer.prefix!=='string'||typeof peer.hash!=='string'||!physicalBase(message.topic)||basePath(exactPath(peer))!==message.topic||!this.receipt({...message,topic:exactPath(peer)})||!Object.values(this.store.data.beacons).some(row=>this.authorized(row.personaId,peer,exactPath(peer))))return;
        const packet=await verifyTopicPresenceEnvelope(message.payload,message.topic,this.now());
        if(!packet||!current())return;
        const event=packet.peer,native={...message,topic:exactPath(event),payload:Buffer.from(JSON.stringify(event))};
        if(!this.receipt(native))return;
        if(packet.proof)await this.observeApproach(native,packet.proof,current);
        if(!current())return;
        return this.observe(native,{presence:packet});
      }
      if(envelope?.kind!=='participant')return;
    }
    let decodedAt=presence?presence.peer.at:this.now();
    if(presence&&presence.until<=this.now())return;
    if(historical){try{decodedAt=JSON.parse(Buffer.from(message.payload).toString()).at;}catch{return;}if(!Number.isSafeInteger(decodedAt)||decodedAt<=0||decodedAt>this.now()+5000||!Number.isSafeInteger(expiry)||expiry<=this.now())return;}
    const event=await decodeParticipation(new Uint8Array(message.payload),message.topic,false,decodedAt);
    if(!current()||!event||event.kind!=='participant'||event.source!=='semantic')return;
    const canonical=this.catalog.get(event.key);if(!canonical||canonical.key!==event.key||canonical.hash!==event.hash||!this.eligibleBadges(event.expression))return;
    if(Object.values(this.store.data.beacons).some(row=>row.identity.token===event.token))return;
    if(!current())return;
    const now=this.now();
    if((historical?expiry:presence?.until??event.until)<=now)return;
    const owners=new Set(Object.values(this.store.data.beacons).filter(row=>row.intended&&this.eligible(row)&&!this.pendingWrites.has(row.id)&&row.topic.source===event.source&&row.topic.key===event.key&&row.topic.hash===event.hash&&beaconPaths(row).includes(message.topic)).map(row=>row.personaId));
    let changed=false;
    for(const personaId of owners){
      const id=sha256(JSON.stringify([personaId,event.source,event.key,event.token]));
      const old=this.store.data.peers[id],prior=old?.sources?.[message.topic];
      const floor=old?.watermark||(old?Object.values(old.sources||{}).reduce((mark,source)=>({revision:Math.max(mark.revision,source.event.revision),sequence:Math.max(mark.sequence,source.event.sequence)}),{revision:old.event.revision,sequence:old.event.sequence}):null);
      if(floor&&(floor.revision>event.revision||floor.sequence>event.sequence))continue;
      if(floor&&floor.revision===event.revision&&floor.sequence===event.sequence){
        const previous=Object.values(old.sources||{}).find(source=>source.event.revision===event.revision&&source.event.sequence===event.sequence);
        if(previous&&renewalContent(previous.event)!==renewalContent(event))continue;
      }
      if(prior&&(prior.event.revision>event.revision||prior.event.sequence>event.sequence))continue;
      if(prior&&prior.event.revision===event.revision&&prior.event.sequence===event.sequence){
        // A live receipt may upgrade exact verified memory. Replays otherwise
        // neither revive a tombstone nor refresh the peer's observation time.
        if(!(prior.historical&&!historical&&renewalContent(prior.event)===renewalContent(event)))continue;
      }
      const sources=old&&floor.revision===event.revision?{...old.sources}:{};
      const pending=this.pendingProofs.get(proofKey(message.server,message.topic,event.sig));
      const proof=!historical&&pending&&pending.proof.until>now&&(pending.generation===undefined||pending.generation===receipt.generation)&&(pending.connection===undefined||pending.connection===receipt.connection)&&bindsApproach(pending.proof,event,message.topic)?pending.proof:undefined;
      sources[message.topic]={event,server:message.server,seenAt:now,historical,expiry:historical?expiry:0,...receipt,...(proof?{proof}:{})};
      const activeSources=Object.entries(sources).filter(([,s])=>s.event.action==='upsert'&&(!s.historical||s.expiry>now));
      const newest=activeSources.sort((a,b)=>b[1].event.sequence-a[1].event.sequence)[0];
      const selected=newest?.[1]||sources[message.topic];
      const groupId=groupFor(selected.event,selected.proof);
      const row={id,personaId,peerKey:groupId||'scope:'+JSON.stringify([event.kind,event.source,event.key,event.token]),groupId,event:selected.event,path:newest?.[0]||message.topic,server:selected.server,sources,watermark:{revision:event.revision,sequence:event.sequence},withdrawn:!newest,firstSeen:old?.firstSeen??now,lastSeen:historical?old?.lastSeen??event.at:now};
      if(!historical&&event.action==='upsert'){
        const key=JSON.stringify([id,message.topic]);const stamp=event.at;
        if(stamp>(this.heard.get(key)||0)){this.heard.delete(key);if(this.heard.size>=Math.max(20000,this.maxPeers*4))this.heard.delete(this.heard.keys().next().value);this.heard.set(key,stamp);}
      }
      this.store.data.peers[id]=row;changed=true;
      if(!old||old.event.revision!==event.revision||old.withdrawn!==row.withdrawn)this.emit('event',{type:row.withdrawn?'peer.withdrawn':old?'peer.updated':'peer.discovered',personaId,peerId:id,topicId:event.key,historical});
    }
    if(changed){
      if(!historical&&event.action==='upsert'){
        if(presence)this.heardArea({...message,topic:basePath(message.topic)});
        else this.channels.remoteParticipant(message);
      }
      const all=Object.values(this.store.data.peers);if(all.length>this.maxPeers)for(const old of all.sort((a,b)=>a.lastSeen-b.lastSeen).slice(0,all.length-this.maxPeers))delete this.store.data.peers[old.id];
      await this.store.save();
    }
  }
  peerView(row) {
    const now=this.now();
    const scoped=Object.entries(row.sources).filter(([path,s])=>(!s.historical||s.expiry>now)&&this.authorized(row.personaId,s.event,path));
    const active=scoped.filter(([,source])=>source.event.action==='upsert').sort((a,b)=>b[1].event.sequence-a[1].event.sequence||Number(!!(b[1].proof||b[1].event.intro))-Number(!!(a[1].proof||a[1].event.intro)));
    const selected=active[0]||scoped.sort((a,b)=>b[1].event.sequence-a[1].event.sequence)[0];
    const authorized=active.length>0;
    const online=active.some(([path])=>{const stamp=this.heard.get(JSON.stringify([row.id,path]));return stamp!==undefined&&now-stamp<ONLINE_MS;});
    const current=this.usable()&&active.some(([path,s])=>!s.historical&&this.heard.has(JSON.stringify([row.id,path]))&&s.event.until>now&&this.transport.status().some(server=>server.id===s.server&&READY.has(server.state)&&server.generation===s.generation&&server.lastConnection===s.connection&&server.subscriptions.some(sub=>sub.topic===path&&sub.status==='acknowledged')));
    const groupId=groupFor(selected?.[1].event,selected?.[1].proof),event=selected?.[1].event??null;
    return structuredClone({...row,event,path:selected?.[0]??null,server:selected?.[1].server??null,sources:Object.fromEntries(scoped),groupId,peerKey:groupId||(event?'scope:'+JSON.stringify([event.kind,event.source,event.key,event.token]):''),withdrawn:!authorized,inScope:scoped.length>0,authorized,online,current});
  }
  peers(personaId,{topicId,includeWithdrawn=false}={}) {
    this.persona(personaId);
    return Object.values(this.store.data.peers).filter(row=>row.personaId===personaId&&(!topicId||row.event.key===topicId)).map(row=>this.peerView(row)).filter(row=>row.authorized||includeWithdrawn&&row.withdrawn&&row.inScope).sort((a,b)=>Number(b.online)-Number(a.online)||b.lastSeen-a.lastSeen||a.id.localeCompare(b.id));
  }
  peer(personaId,id) {
    this.persona(personaId);const row=this.store.data.peers[id];requireThat(row?.personaId===personaId,'PEER_NOT_FOUND','Peer not found for this Persona.',404);
    const result=this.peerView(row);requireThat(result.authorized&&!result.withdrawn,'PEER_SCOPE_UNAVAILABLE','Peer is no longer in an authorized Beacon scope.',409);return result;
  }
}

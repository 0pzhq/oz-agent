import { EventEmitter } from 'node:events';
import { webcrypto } from 'node:crypto';
import { geographyFor, geographyView, beaconPaths, autoGeography, validPins } from './geo.mjs';
import { newId, createIdentity, signer, sha256 } from './identity.mjs';
import { AgentError, requireThat, onlyKeys, object } from './errors.mjs';
import { validDisclosure, validAuthoredExpression, unsignedParticipation, signParticipation, decodeParticipation, verifySignature } from './vendor/live-codec.mjs';

const READY = new Set(['READY','CONNECTED','RESTORING']);
const strip = row => { const {identity, pendingWithdrawal, lastPublications, ...publicRow} = row; return structuredClone({...publicRow,token:identity.token,publicKey:identity.publicKey}); };
const stable = value => Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value;
// The same renewal is signed separately for each ancestor. Signature bytes and
// the GEO prefix differ; the disclosed content and directed address must agree.
const renewalContent = event => {
  const {prefix,sig,...content}=event;
  if(content.intro){const {groupSig,...address}=content.intro;content.intro=address;}
  return JSON.stringify(stable(content));
};
const groupFor = event => event?.intro?.group?'persona:'+sha256(Buffer.from(event.intro.group,'hex')):'';

const PRESENCE_VERSION = 'oz-topic-presence-1';
const PRESENCE_TTL_MS = 180000;
async function signTopicPresence(peer, topics, until, privateKey) {
  const packet = { v: PRESENCE_VERSION, peer, at: peer.at, until, topics: [...new Set(topics)] };
  const signingBytes = Buffer.from(JSON.stringify([PRESENCE_VERSION, peer.sig, packet.at, packet.until, packet.topics]));
  const sig = await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, signingBytes);
  packet.sig = Buffer.from(sig).toString('hex');
  return JSON.stringify(packet);
}


export class Discovery extends EventEmitter {
  constructor({store,catalog,transport,privateClient,renewMs=15000,leaseMs=45000,maxBeacons=256,maxPeers=4096}) {
    super(); Object.assign(this,{store,catalog,transport,privateClient,renewMs,leaseMs,maxBeacons,maxPeers});
    this.leases=new Map();this.jobs=new Map();this.jobAborts=new Map();this.publications=new Map();this.running=false;this.incoming=Promise.resolve();
    this.mutations=Promise.resolve();this.pendingWrites=new Set();
    this.onMessage = message => {
      if(!this.running || !message?.topic?.startsWith('/oz/geohash/') || message.retain || !message.payload?.length || message.payload.length > 2*1024*1024)return;
      if(this.pendingIncoming>=256)return;
      this.pendingIncoming=(this.pendingIncoming||0)+1;
      this.incoming=this.incoming.then(()=>this.observe(message)).catch(error=>this.emit('diagnostic',{code:'DISCOVERY_REJECTED',message:error.message})).finally(()=>this.pendingIncoming--);
    };
    this.onStatus=()=>{if(this.running)void this.tick();};
  }
  async start() {
    if(this.running)return;
    this.running=true;this.transport.on('message',this.onMessage);this.transport.on('status',this.onStatus);
    this.reconcile();
    this.timer=setInterval(()=>void this.tick(),1000);this.timer.unref?.();
  }
  async stop() {
    this.running=false;clearInterval(this.timer);this.transport.off('message',this.onMessage);this.transport.off('status',this.onStatus);
    for(const abort of this.jobAborts.values())abort.abort();
    for(const releases of this.leases.values())for(const release of releases)release();this.leases.clear();
    await this.mutations;await Promise.allSettled([...this.jobs.values()]);await this.incoming;
  }
  mutate(work) {
    const next=this.mutations.then(work);this.mutations=next.catch(()=>{});return next;
  }
  async commitBeacon(row,previous) {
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
    const now=Date.now(),published=this.publications.get(row.id)||{};
    const servers=this.transport.status();
    const ready=servers.filter(server=>READY.has(server.state));
    const coverage=servers.map(server=>({server:server.id,paths:beaconPaths(row).map(path=>({path,sent:!!published[server.id]?.[path]&&published[server.id][path].until>now&&published[server.id][path].generation===server.generation,until:published[server.id]?.[path]?.until||0}))}));
    const sent=coverage.filter(server=>server.paths.every(path=>path.sent)).length;
    return {...strip(row),status:!row.intended?'removed':sent===servers.length&&sent?'published':sent?'partial':ready.length?'pending':'waiting-for-network',coverage,geography:geographyView(row)};
  }
  participation(input,topic) {
    onlyKeys(input,['mode','roles','relevants','expression'],'participation');
    const result={mode:input.mode??'VIRTUAL',roles:input.roles??[],relevants:input.relevants??[],...(input.expression!==undefined?{expression:input.expression}:{})};
    requireThat(validDisclosure(result)&&validAuthoredExpression(result.expression),'INVALID_PARTICIPATION','Participation must satisfy the existing OZ Role, expression, and disclosure contract.');
    requireThat(!result.expression?.badges||result.expression.badges[0].topic===topic.key,'INVALID_PARTICIPATION','A Topic badge must refer to this exact Topic.');
    requireThat(this.eligibleBadges(result.expression),'TOPIC_NOT_FOUND','A disclosed badge must resolve in MAINSTREAM.',404);
    return structuredClone(result);
  }
  async create(input) {
    return this.mutate(async()=>{
    onlyKeys(input,['personaId','topicId','latitude','longitude','precision','geoMode','participation','grouped']);
    this.persona(input.personaId);
    const topic=this.catalog.get(input.topicId);requireThat(topic,'TOPIC_NOT_FOUND','Resolve a canonical Topic from MAINSTREAM before creating a Beacon.',404);
    const geography=geographyFor(input,this.store.data.geoip?.pins);
    const participation=this.participation(object(input.participation,'participation'),topic);
    requireThat(input.grouped===undefined||typeof input.grouped==='boolean','INVALID_INPUT','grouped must be boolean.');
    requireThat(Object.values(this.store.data.beacons).filter(row=>row.intended).length<this.maxBeacons,'CAPACITY','Beacon capacity reached.',409);
    const now=Date.now(),row={id:newId(),personaId:input.personaId,topic:{source:'semantic',key:topic.key,hash:topic.hash,label:topic.label},...geography,participation,grouped:input.grouped??true,identity:await createIdentity(),revision:1,sequence:0,createdAt:now,updatedAt:now,intended:true,pendingWithdrawal:[],lastPublications:{}};
    await this.commitBeacon(row);this.reconcile();this.emit('event',{type:'beacon.created',personaId:row.personaId,beaconId:row.id});void this.tick();return this.view(row);
    });
  }
  async update(id,input) {
    return this.mutate(async()=>{
    onlyKeys(input,['latitude','longitude','precision','geoMode','participation','grouped']);
    const old=this.store.data.beacons[id];requireThat(old?.intended,'BEACON_NOT_FOUND','Active Beacon does not exist.',404);requireThat(this.eligible(old),'TOPIC_NOT_FOUND','Beacon Topic is not in the active catalog.',404);
    requireThat(input.grouped===undefined||typeof input.grouped==='boolean','INVALID_INPUT','grouped must be boolean.');
    const next={...old,...geographyFor(input,this.store.data.geoip?.pins,old),participation:input.participation===undefined?old.participation:this.participation(input.participation,old.topic),grouped:input.grouped??old.grouped,revision:old.revision+1,updatedAt:Date.now()};
    if(next.geoMode==='explicit')delete next.geohashes;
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
      this.leases.set(row.id,beaconPaths(row).map(path=>this.transport.subscribe(path,{qos:0})));this.routeVersions.set(row.id,beaconPaths(row).join('|'));
    }
  }
  async tick() {
    if(!this.running)return;
    for(const row of Object.values(this.store.data.beacons)){
      if(this.jobs.has(row.id)||this.pendingWrites.has(row.id))continue;
      if(!row.intended&&!row.pendingWithdrawal?.length)continue;
      const serverRows=this.transport.status().filter(server=>READY.has(server.state));if(!serverRows.length)continue;
      const previous=this.publications.get(row.id)||{};
      const due=row.pendingWithdrawal?.length||row.intended&&serverRows.some(server=>beaconPaths(row).some(path=>!previous[server.id]?.[path]||previous[server.id][path].generation!==server.generation||Date.now()-previous[server.id][path].at>=this.renewMs));
      if(!due)continue;
      const abort=new AbortController();this.jobAborts.set(row.id,abort);
      const task=this.publish(row,serverRows,abort.signal).catch(error=>{this.emit('diagnostic',{code:error.code||'BEACON_PUBLISH',message:error.message,beaconId:row.id});}).finally(()=>{this.jobs.delete(row.id);this.jobAborts.delete(row.id);});
      this.jobs.set(row.id,task);
    }
  }
  async publish(row,servers,signal) {
    const current=()=>this.running&&!signal?.aborted&&!this.pendingWrites.has(row.id)&&this.store.data.beacons[row.id]===row;
    const sameServer=server=>this.transport.status().some(actual=>actual.id===server.id&&READY.has(actual.state)&&actual.generation===server.generation&&actual.lastConnection===server.lastConnection);
    const removed=[...(row.pendingWithdrawal||[])],at=Date.now();
    if(!current())return;
    const withdrawalSequence=removed.length?++row.sequence:0,sequence=row.intended?++row.sequence:row.sequence;
    await this.store.save();if(!current())return;
    const privateKey=await signer(row.identity),cache=new Map();
    const packet=async(path,action)=>{
      const key=action+path;if(cache.has(key))return cache.get(key);
      const result=(async()=>{
        const event=unsignedParticipation(row.topic,row.participation,row.identity,path.split('/')[3],row.revision,action==='withdraw'?withdrawalSequence:sequence,at,at+this.leaseMs,action);
        if(action==='upsert')event.intro=await this.privateClient.addressMaterial({personaId:row.personaId,identity:row.identity,event,grouped:row.grouped});
        return signParticipation(event,privateKey);
      })();cache.set(key,result);return result;
    };
    const withdrawn=new Map(removed.map(path=>[path,new Set()]));
    for(const server of servers){
      if(!sameServer(server))continue;
      for(const path of removed){
        if(!current())return;
        const event=await packet(path,'withdraw');if(!current())return;
        if(!sameServer(server))break;
        try {await this.transport.publish(path,JSON.stringify(event),{qos:0,server:server.id,timeoutMs:4000,signal});if(current()&&sameServer(server))withdrawn.get(path).add(server.id);}catch{}
      }
      if(!row.intended||!this.eligible(row))continue;
      for(const path of beaconPaths(row)){
        if(!current())return;
        const acknowledged=this.transport.status().find(s=>s.id===server.id)?.subscriptions.some(s=>s.topic===path&&s.status==='acknowledged');if(!acknowledged)continue;
        const event=await packet(path,'upsert');if(!current())return;
        if(!sameServer(server)||!this.transport.status().find(s=>s.id===server.id)?.subscriptions.some(s=>s.topic===path&&s.status==='acknowledged'))break;
        try {
          await this.transport.publish(path,JSON.stringify(event),{qos:0,server:server.id,timeoutMs:4000,signal});
          if(!current())return;if(!sameServer(server))break;
          const published=this.publications.get(row.id)||{};published[server.id]??={};published[server.id][path]={at,until:event.until,generation:server.generation};this.publications.set(row.id,published);
          row.lastPublications[path]={until:event.until,revision:row.revision};
          // Publish oz-topic-presence-1 wrapper on the base geohash path so web clients observe us as online.
          if(event.action==='upsert' && event.source==='semantic' && event.prefix && event.sig){
            const basePath='/oz/geohash/'+event.prefix;
            const until=Math.min(event.until, at+PRESENCE_TTL_MS);
            try {
              const clean={...event}; delete clean.intro; const presence=await signTopicPresence(clean, [clean.key], until, privateKey);
              if(current() && sameServer(server)) await this.transport.publish(basePath, presence, {qos:0, server:server.id, timeoutMs:4000, signal});
            } catch {}
          }
        } catch {}
      }
    }
    if(!current())return;
    const totalServers=this.transport.status().length;
    row.pendingWithdrawal=removed.filter(path=>withdrawn.get(path).size<totalServers);
    await this.store.save();
    if(row.intended)this.emit('event',{type:'beacon.published',personaId:row.personaId,beaconId:row.id,status:this.view(row).status});
  }
  authorized(personaId,event,path) {
    return Object.values(this.store.data.beacons).some(row=>row.intended&&this.eligible(row)&&!this.pendingWrites.has(row.id)&&row.personaId===personaId&&row.topic.source===event.source&&row.topic.key===event.key&&row.topic.hash===event.hash&&beaconPaths(row).includes(path));
  }
  isOriginCurrent(personaId,route,origin) {
    // OZ-052 origin carries exactly key/token/revision. Its scope is bound by
    // this Beacon's dedicated signing identity, not additional wire fields.
    return !!origin&&Object.values(this.store.data.beacons).some(row=>row.intended&&this.eligible(row)&&!this.pendingWrites.has(row.id)&&row.personaId===personaId&&row.identity.publicKey===route?.sign&&row.identity.token===origin.token&&row.topic.key===origin.key&&row.revision===origin.revision);
  }
  receipt(message) {
    if(!this.running||message.signal?.aborted)return null;
    const server=this.transport.status().find(row=>row.id===message.server);
    if(!server||!READY.has(server.state)||!server.subscriptions?.some(sub=>sub.topic===message.topic&&sub.status==='acknowledged'))return null;
    if(message.generation!==undefined&&message.generation!==server.generation||message.connection!==undefined&&message.connection!==server.lastConnection)return null;
    return {generation:server.generation,connection:server.lastConnection};
  }
  async observe(message,{historical=false,expiry}={}) {
    if(!message||message.retain||!message.payload?.length||message.payload.length>2*1024*1024)return;
    const receipt=this.receipt(message);if(!receipt)return;
    const current=()=>{const actual=this.receipt(message);return actual&&actual.generation===receipt.generation&&actual.connection===receipt.connection;};
    let decodedAt=Date.now();
    if(historical){try{decodedAt=JSON.parse(Buffer.from(message.payload).toString()).at;}catch{return;}if(!Number.isSafeInteger(decodedAt)||decodedAt<=0||decodedAt>Date.now()+5000||!Number.isSafeInteger(expiry)||expiry<=Date.now())return;}
    const event=await decodeParticipation(new Uint8Array(message.payload),message.topic,false,decodedAt);
    if(!current()||!event||event.kind!=='participant'||event.source!=='semantic')return;
    const canonical=this.catalog.get(event.key);if(!canonical||canonical.key!==event.key||canonical.hash!==event.hash||!this.eligibleBadges(event.expression))return;
    if(Object.values(this.store.data.beacons).some(row=>row.identity.token===event.token))return;
    if(event.intro?.group){
      const material=new TextEncoder().encode(JSON.stringify(['oz-address-1',event.publicKey,event.intro.box,event.key,event.revision,event.intro.group]));
      if(!await verifySignature(event.intro.group,event.intro.groupSig,material))return;
    }
    if(!current())return;
    const now=Date.now();
    const owners=new Set(Object.values(this.store.data.beacons).filter(row=>row.intended&&this.eligible(row)&&!this.pendingWrites.has(row.id)&&row.topic.source===event.source&&row.topic.key===event.key&&row.topic.hash===event.hash&&beaconPaths(row).includes(message.topic)).map(row=>row.personaId));
    let changed=false;
    for(const personaId of owners){
      const id=sha256(JSON.stringify([personaId,event.source,event.key,event.token]));
      const old=this.store.data.peers[id],prior=old?.sources?.[message.topic];
      const floor=old?.watermark||(old?Object.values(old.sources||{}).reduce((mark,source)=>({revision:Math.max(mark.revision,source.event.revision),sequence:Math.max(mark.sequence,source.event.sequence)}),{revision:old.event.revision,sequence:old.event.sequence}):null);
      if(floor&&(floor.revision>event.revision||floor.sequence>event.sequence))continue;
      if(floor&&floor.revision===event.revision&&floor.sequence===event.sequence){
        const previous=Object.values(old.sources||{}).find(source=>source.event.revision===event.revision&&source.event.sequence===event.sequence);
        if(previous&&previous.event.action===event.action)continue;
      }
      const row={id,personaId,event,sources:{...old?.sources,[message.topic]:{event,server:message.server,generation:receipt.generation,connection:receipt.connection,seenAt:now,historical,expiry:historical?expiry:undefined}},lastSeen:now,watermark:{revision:event.revision,sequence:event.sequence},withdrawn:event.action==='withdraw'};
      this.store.data.peers[id]=row;changed=true;
      if(!old||old.event.revision!==event.revision||old.withdrawn!==row.withdrawn)this.emit('event',{type:row.withdrawn?'peer.withdrawn':old?'peer.updated':'peer.discovered',personaId,peerId:id,topicId:event.key,historical});
    }
    if(changed){
      const all=Object.values(this.store.data.peers);if(all.length>this.maxPeers)for(const old of all.sort((a,b)=>a.lastSeen-b.lastSeen).slice(0,all.length-this.maxPeers))delete this.store.data.peers[old.id];
      await this.store.save();
    }
  }
  peerView(row) {
    const now=Date.now();
    const scoped=Object.entries(row.sources).filter(([path,s])=>(!s.historical||s.expiry>now)&&this.authorized(row.personaId,s.event,path));
    const active=scoped.filter(([,source])=>source.event.action==='upsert').sort((a,b)=>b[1].event.sequence-a[1].event.sequence);
    const selected=active[0]||scoped.sort((a,b)=>b[1].event.sequence-a[1].event.sequence)[0];
    const authorized=active.length>0;
    const online=active.some(([path,s])=>!s.historical&&s.event.until>now&&now-s.seenAt<90000&&this.transport.status().some(server=>server.id===s.server&&READY.has(server.state)&&server.generation===s.generation&&server.lastConnection===s.connection&&server.subscriptions.some(sub=>sub.topic===path&&sub.status==='acknowledged')));
    const groupId=groupFor(selected?.[1].event),event=selected?.[1].event??null;
    return structuredClone({...row,event,path:selected?.[0]??null,server:selected?.[1].server??null,sources:Object.fromEntries(scoped),groupId,peerKey:groupId||(event?'scope:'+JSON.stringify([event.kind,event.source,event.key,event.token]):''),withdrawn:!authorized,inScope:scoped.length>0,authorized,online,current:online});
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

import {beaconPaths,parseRoute} from './geo.mjs';
import {createIdentity,newId,sha256} from './identity.mjs';
import {onlyKeys,requireThat} from './errors.mjs';
import {AI_KIND} from './participant-kind.mjs';
import {parseCoordinate,OZD_PREFIX} from './discovery-link.mjs';
import {joinedRoom,placeRoutes} from './place-link.mjs';
import {validExpression} from './vendor/live-codec.mjs';
import {PRESENCE_KEY,PERSONA_VERSION,ART_VERSION,signRecord,verifyRecord,validArt} from './persona-record.mjs';

const keyFor=(...parts)=>JSON.stringify(parts);
const limit=4096, recentMs=20*60_000, maxPlaces=32;
const bound=(map,key,value)=>{
  if(map.size>=limit&&!map.has(key))map.delete(map.keys().next().value);
  map.set(key,value);
};

// Listening only uses area subscriptions already owned by a Persona. Opting in
// to a public profile is separate from publishing an individual Topic Beacon.
// Joining a place (OZD2) is its own opt-in: it owns the place's routes and
// publishes the same presence there, with no Topic.
export class People {
  constructor({discovery,clock}){
    Object.assign(this,{discovery,clock,transport:discovery.transport,store:discovery.store});
    this.configs=this.store.data.presence??={};
    this.placeRows=this.store.data.places??={};this.leases=new Map();
    this.routes=new Map();this.sources=new Map();this.art=new Map();
    this.tasks=new Set();this.abort=new AbortController();
    this.onFrame=frame=>{
      if(this.tasks.size>=48||frame.retain||!frame.payload?.length||frame.payload.length>262144||
         parseRoute(frame.topic)?.base!==frame.topic||!discovery.receipt(frame))return;
      const head=Buffer.from(frame.payload.subarray(0,48)).toString();
      if(head.startsWith('{"v":"oz-persona-'))this.track(this.receive(frame));
    };
    this.onHello=({server,path,generation,connection})=>{
      for(const route of this.routes.values())if(route.server===server&&route.topic===path&&
        route.generation===generation&&route.connection===connection)this.startSend(route,true);
    };
    this.onChange=e=>{if(e.type.startsWith('beacon.'))this.tick();};
    discovery.on('event',this.onChange);discovery.on('areaHello',this.onHello);
    this.transport.on('message',this.onFrame);
    this.timer=setInterval(()=>this.tick(),1000);this.timer.unref();
    this.listen();
  }
  track(job){
    this.tasks.add(job);
    job.catch(error=>{if(!this.abort.signal.aborted)this.discovery.emit('diagnostic',{code:'PERSONA_PRESENCE',message:error.message});})
      .finally(()=>this.tasks.delete(job));
  }
  eligible(row,owner){
    return row?.intended&&row.personaId===owner&&!this.discovery.pendingWrites.has(row.id)&&
      this.discovery.eligible(row)&&row.geohash!=='00000';
  }
  authorized(owner){
    return new Set([...this.beaconBases(owner),...this.placeBases(owner)]);
  }
  beaconBases(owner){
    return Object.values(this.store.data.beacons).filter(row=>this.eligible(row,owner)).flatMap(row=>
      beaconPaths(row).map(path=>parseRoute(path).base));
  }
  // A renamed Persona stops taking part until the place is joined again.
  joined(owner,config=this.configs[owner]){
    const name=this.store.data.personas[owner]?.name;
    if(!name||name!==config?.name)return [];
    return Object.values(this.placeRows).filter(row=>row.personaId===owner&&row.name===name);
  }
  placeBases(owner,config){
    return this.joined(owner,config).flatMap(row=>placeRoutes(parseCoordinate(row.coordinate)));
  }
  roomRoute(row){
    return joinedRoom(parseCoordinate(row.coordinate)).route;
  }
  listen(){
    const wanted=new Set(Object.keys(this.configs).flatMap(owner=>this.placeBases(owner)));
    for(const [path,release] of this.leases)if(!wanted.has(path)){release();this.leases.delete(path);}
    for(const path of wanted)if(!this.leases.has(path))
      this.leases.set(path,this.transport.subscribe(path,{qos:0,priority:1}));
  }
  selected(owner,config){
    const name=this.store.data.personas[owner]?.name;
    if(!config||!name||name!==config.name)return [];
    return config.beacons.map(b=>{
      const row=this.store.data.beacons[b.id];
      return this.eligible(row,owner)&&row.revision===b.revision&&row.grouped&&row.participation.expression?.name===name?row:null;
    }).filter(Boolean);
  }
  admits(owner,route,origin){
    const config=this.configs[owner];
    return origin?.key===PRESENCE_KEY&&origin.revision===1&&config?.identity?.token===origin.token&&
      config?.identity?.publicKey===route?.sign&&
      (this.selected(owner,config).length>0||this.joined(owner,config).length>0);
  }
  view(owner){
    this.discovery.persona(owner);
    const config=this.configs[owner];
    const beaconIds=this.selected(owner,config).map(b=>b.id);
    const placeIds=this.joined(owner,config).map(p=>p.id);
    return {enabled:beaconIds.length>0||placeIds.length>0,beaconIds,placeIds,...(config?{token:config.identity.token,art:structuredClone(config.art)}:{}),
      coverage:[...this.routes.values()].filter(r=>r.owner===owner).map(r=>({server:r.server,path:r.topic,
        forwarded:!!r.forwarded&&this.clock.usable()&&r.until>this.clock.now()&&!!this.discovery.receipt(r)}))};
  }
  async configure(owner,input){
    const {name}=this.discovery.persona(owner);
    onlyKeys(input,['beaconIds','art']);
    const {beaconIds,art={}}=input;
    requireThat(Array.isArray(beaconIds)&&beaconIds.length<=256&&new Set(beaconIds).size===beaconIds.length&&
      beaconIds.every(id=>typeof id==='string'),'INVALID_INPUT','Give a list of distinct Beacon IDs.');
    onlyKeys(art,['avatar','background'],'art');
    requireThat(Object.entries(art).every(([slot,ref])=>validArt(slot,ref)),'INVALID_INPUT','Invalid Persona art reference.');
    const previous=this.configs[owner];
    if(!previous&&!beaconIds.length)return this.view(owner);
    const config={identity:previous?.identity??await createIdentity(),name,art:structuredClone(art),
      sendArt:!!previous?.sendArt||!!Object.keys(art).length,
      beacons:beaconIds.map(id=>({id,revision:this.store.data.beacons[id]?.revision}))};
    requireThat(this.selected(owner,config).length===beaconIds.length,'INVALID_BEACON',
      'Presence requires active, grouped area Beacons displaying this Persona name.');
    this.pending=owner;
    this.configs[owner]=config;
    try{await this.store.save();}catch(error){
      if(previous)this.configs[owner]=previous;else delete this.configs[owner];throw error;
    }finally{this.pending=null;}
    this.tick();
    return this.view(owner);
  }

  // The user's authorization to take part in one place: exactly the routes of its coordinate.
  async join(owner,coordinate){
    const {name}=this.discovery.persona(owner);
    const context=parseCoordinate(coordinate);
    requireThat(context.version===2,'INVALID_PLACE_COORDINATE','Only an ozd2 place coordinate can be joined here. An ozd1 coordinate is joined with a Beacon.');
    requireThat(validExpression({name,gender:AI_KIND}),'INVALID_ATTRIBUTES','The Persona name cannot be published in a presence.');
    const old=Object.values(this.placeRows).find(row=>row.personaId===owner&&row.coordinate===context.token);
    const previous=this.configs[owner];
    if(old&&old.name===name&&previous?.name===name)return this.place(owner,old.id);
    requireThat(old||Object.keys(this.placeRows).length<maxPlaces,'CAPACITY',`This client supports up to ${maxPlaces} places.`,409);
    const config={art:{},sendArt:false,beacons:[],...previous,identity:previous?.identity??await createIdentity(),name};
    const row={id:old?.id??newId(),personaId:owner,name,coordinate:context.token,createdAt:old?.createdAt??Date.now()};
    this.pending=owner;
    this.configs[owner]=config;this.placeRows[row.id]=row;
    try{await this.store.save();}catch(error){
      if(previous)this.configs[owner]=previous;else delete this.configs[owner];
      if(old)this.placeRows[old.id]=old;else delete this.placeRows[row.id];
      throw error;
    }finally{this.pending=null;}
    this.listen();this.tick();
    this.discovery.emit('event',{type:'place.joined',personaId:owner,placeId:row.id});
    return this.place(owner,row.id);
  }
  async leave(id){
    const row=this.placeRows[id];requireThat(row,'PLACE_NOT_FOUND','This place is not joined.',404);
    delete this.placeRows[id];
    try{await this.store.save();}catch(error){this.placeRows[id]=row;throw error;}
    this.tick();
    this.discovery.emit('event',{type:'place.left',personaId:row.personaId,placeId:id});
    return {id,left:true};
  }
  membership(owner,id){
    const row=this.placeRows[id];
    requireThat(row?.personaId===owner,'PLACE_NOT_FOUND','This place is not joined by this Persona.',404);
    return row;
  }
  place(owner,id){
    const row=this.membership(owner,id),context=parseCoordinate(row.coordinate),routes=placeRoutes(context);
    const active=this.joined(owner).includes(row),{geohash,precision,center,bounds}=context;
    const coverage=this.transport.status().flatMap(server=>routes.map(path=>{
      const route=this.routes.get(keyFor(owner,server.id,path));
      return {server:server.id,path,forwarded:!!(active&&route?.forwarded&&this.clock.usable()&&route.until>this.clock.now()&&this.discovery.receipt(route))};
    }));
    const sent=coverage.filter(c=>c.forwarded).length;
    return {id,personaId:owner,participantKind:AI_KIND,coordinate:row.coordinate,url:OZD_PREFIX+row.coordinate,place:context.place,
      geo:{geohash,precision,center,bounds},room:joinedRoom(context),createdAt:row.createdAt,
      status:!active?'inactive':sent&&sent===coverage.length?'published':sent?'partial':'pending',coverage};
  }
  places(owner){
    this.discovery.persona(owner);
    return Object.values(this.placeRows).filter(row=>row.personaId===owner).map(row=>this.place(owner,row.id));
  }
  // The people heard on this place's routes.
  heardAt(owner,id){
    const routes=new Set(placeRoutes(parseCoordinate(this.membership(owner,id).coordinate)));
    return this.list(owner).filter(person=>person.paths.some(path=>routes.has(path)));
  }

  tick(){
    if(this.abort.signal.aborted)return;
    this.listen();
    const now=this.clock.now();
    for(const [key,s] of this.sources)if(s.seenAt+recentMs<=now)this.sources.delete(key);
    for(const [key,s] of this.art)if(s.until<=now)this.art.delete(key);
    const wanted=new Map(),brokers=this.transport.status();
    for(const [owner,config] of Object.entries(this.configs)){
      if(owner===this.pending){
        for(const [key,r] of this.routes)if(r.owner===owner)wanted.set(key,r);
        continue;
      }
      const groups=new Map();
      for(const row of this.selected(owner,config))for(const path of beaconPaths(row)){
        const {base}=parseRoute(path);
        if(!groups.has(base))groups.set(base,new Map());
        groups.get(base).set(row.topic.key,{key:row.topic.key,roles:row.participation.roles,mode:row.participation.mode});
      }
      for(const path of this.placeBases(owner,config))if(!groups.has(path))groups.set(path,new Map());
      for(const [topic,group] of groups)for(const s of brokers){
        const frame={topic,server:s.id,generation:s.generation,connection:s.lastConnection};
        if(!this.discovery.receipt(frame))continue;
        const key=keyFor(owner,s.id,topic),old=this.routes.get(key);
        const topics=[...group.values()].sort((a,b)=>a.key.localeCompare(b.key));
        const same=old?.config===config&&old.generation===s.generation&&old.connection===s.lastConnection&&
          JSON.stringify(old.topics)===JSON.stringify(topics);
        wanted.set(key,same?old:{...frame,key,owner,config,topics,due:0});
      }
    }
    for(const [key,r] of this.routes)if(!wanted.has(key)&&(r.busy||r.announced)&&this.clock.usable())
      this.track(this.publish(r,true));
    this.routes=wanted;
    for(const r of wanted.values())if(r.due<=now)this.startSend(r,false);
  }
  current(r){
    if(this.pending===r.owner||this.routes.get(r.key)!==r||!this.discovery.receipt(r)||this.configs[r.owner]!==r.config)return false;
    const eligible=this.selected(r.owner,r.config);
    const covered=this.placeBases(r.owner,r.config).includes(r.topic)||
      eligible.some(b=>beaconPaths(b).some(path=>parseRoute(path).base===r.topic));
    return covered&&r.topics.every(t=>eligible.some(b=>b.topic.key===t.key&&beaconPaths(b).includes(r.topic+'/'+b.topic.hash)));
  }
  startSend(r,answer){
    if(r.busy||this.tasks.size>=4||!this.clock.usable()||!this.current(r))return;
    r.busy=true;
    this.track(this.publish(r,false).then(sent=>{
      if(!answer){
        r.due=this.clock.now()+(sent?this.discovery.traffic.renewal(15000,{heardOthers:r.heard,maxIntervalMs:75000}):5000);
        r.heard=false;
      }
    }).catch(e=>{r.due=this.clock.now()+5000;throw e;}).finally(()=>{r.busy=false;}));
  }
  async publish(r,withdraw){
    const {identity,name,art,sendArt}=r.config;
    const expression={name,gender:AI_KIND};
    const intro=withdraw?undefined:await this.discovery.privateClient.addressMaterial({personaId:r.owner,identity,grouped:true,
      event:{action:'upsert',key:PRESENCE_KEY,revision:1,expression,publicKey:identity.publicKey,token:identity.token}});
    if(!withdraw&&!this.current(r))return false;
    const at=this.clock.now(),until=at+90_000;
    const timing={prefix:parseRoute(r.topic).prefix,sequence:this.sequence=Math.max(at,(this.sequence??0)+1),at,until};
    const packet=await signRecord(identity,{v:PERSONA_VERSION,action:withdraw?'withdraw':'upsert',revision:1,...timing,
      ...(withdraw?{topics:[]}:{expression,topics:r.topics,intro})});
    const send=async value=>{
      if(!this.clock.usable()||(!withdraw&&!this.current(r)))return false;
      const publish=this.transport.publishConfirmed??this.transport.publish;
      const result=await publish.call(this.transport,r.topic,JSON.stringify(value),{server:r.server,qos:0,retain:false,signal:this.abort.signal});
      return result.status==='sent'&&result.forwarded!==false;
    };
    const ok=await send(packet);
    if(!withdraw&&this.current(r)){
      r.announced=true;r.forwarded=ok;r.until=until;
      if(ok&&sendArt)return send(await signRecord(identity,{v:ART_VERSION,...timing,...art}));
    }
    return ok;
  }

  async receive(frame){
    const {topic,server,generation,connection}=frame;
    const owners=Object.keys(this.store.data.personas).filter(id=>this.authorized(id).has(topic));
    if(!owners.length||!this.clock.usable())return;
    const verified=await verifyRecord(frame.payload,topic,server,this.clock.now());
    if(!verified||!this.clock.usable()||!this.discovery.receipt(frame)||this.abort.signal.aborted)return;
    const {record:r,art}=verified,now=this.clock.now();
    if(r.until<=now||Object.values(this.configs).some(c=>c.identity.token===r.token))return;
    const key=keyFor(r.token,topic);
    if(art){
      if((this.art.get(key)?.sequence??0)<r.sequence)bound(this.art,key,{art,sequence:r.sequence,until:r.until});
      return;
    }
    const prior=this.sources.get(key);
    if(prior&&(prior.record.sequence>r.sequence||prior.record.sequence===r.sequence&&r.action!=='withdraw'))return;
    for(const route of this.routes.values())if(route.server===server&&route.topic===topic)route.heard=true;
    if(r.action==='upsert')this.discovery.heardArea(frame);
    bound(this.sources,key,{...verified,owners,seenAt:now,server,topic,generation,connection});
  }
  list(owner){
    this.discovery.persona(owner);
    const paths=this.authorized(owner),rows=new Map(),now=this.clock.now();
    for(const [key,s] of this.sources){
      if(!s.owners.includes(owner)||!paths.has(s.topic)||!s.event||now-s.seenAt>=recentMs)continue;
      const {token}=s.record,prior=rows.get(token);
      const current=this.clock.usable()&&s.record.until>now&&!!this.discovery.receipt(s);
      const topics=prior?.topics??new Map();
      for(const line of s.record.topics)if(this.discovery.catalog.get(line.key)?.id===line.key)topics.set(line.key,line);
      const fresh=!prior||Number(current)>Number(prior.current)||current===prior.current&&s.record.sequence>prior.record.sequence;
      const image=this.art.get(key);
      const base=fresh?{id:sha256(keyFor(owner,'semantic',PRESENCE_KEY,token)),personaId:owner,peerKey:s.peerKey,
        event:s.event,record:s.record,path:s.topic,server:s.server,lastSeen:s.seenAt,current,
        online:now-s.seenAt<300_000,...(image?.until>now?{art:image.art}:{})}:prior;
      rows.set(token,{...base,topics,partial:!!(prior?.partial||s.record.more),paths:[...(prior?.paths??[]),s.topic]});
    }
    return structuredClone([...rows.values()].map(r=>({...r,topics:[...r.topics.values()]})));
  }
  async stop(){
    clearInterval(this.timer);this.abort.abort();
    this.transport.off('message',this.onFrame);
    this.discovery.off('event',this.onChange);this.discovery.off('areaHello',this.onHello);
    await Promise.allSettled(this.tasks);
    for(const release of this.leases.values())release();
    this.sources.clear();this.art.clear();this.routes.clear();this.leases.clear();
  }
}

import {randomBytes} from 'node:crypto';
import {beaconPaths,parseRoute} from './geo.mjs';
import {onlyKeys,requireThat} from './errors.mjs';
import {sha256,signer} from './identity.mjs';
import {encode,sign,verify} from './private-codec.mjs';
import {EMOJIS} from './vendor/live-codec.mjs';

// OZ_ROOM is public, ephemeral traffic on an existing exact Topic route, or, under one
// reserved key, on the route of a joined place (the OZ Client's Pin room).
// No directed mail, store, history recovery or extra subscription is involved.
export const PIN_ROOM_KEY='oz:pin-room';
const header=['kind','v','type','source','key','hash','prefix','id','publicKey','anon','at','until'];
const decoder=new TextDecoder('utf-8',{fatal:true});
const textOK=v=>typeof v==='string'&&!!v.trim()&&Buffer.byteLength(v)<=500&&!/[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(v);
const targetOK=v=>v==='topic'||(typeof v==='string'&&/^[a-f0-9]{64}$/.test(v));
const fields=type=>type==='line'?[...header,'text']:[...header,'emoji','target'];
const material=packet=>encode(fields(packet.type).map(key=>packet[key]));

export async function checkRoom(bytes,path,now){
  try{
    const route=parseRoute(path);
    if(!route||!route.topicHash&&route.cell.length<3||!(bytes instanceof Uint8Array)||bytes.byteLength>4096)return;
    const p=JSON.parse(decoder.decode(bytes));
    if(p?.kind!=='OZ_ROOM'||p.v!=='oz-room-1'||!['line','emoji'].includes(p.type))return;
    const keys=[...fields(p.type),'sig'];
    if(Object.keys(p).length!==keys.length||Object.keys(p).some((k,i)=>k!==keys[i]))return;
    // An area or semantic base route carries the Pin room and nothing else, bound to its whole prefix.
    const pin=!route.topicHash;
    if(pin?p.key!==PIN_ROOM_KEY||p.source!=='semantic':p.key===PIN_ROOM_KEY)return;
    if(p.hash!==(pin?sha256(PIN_ROOM_KEY).slice(0,16):route.topicHash)||p.prefix!==(pin?route.prefix:route.cell)||typeof p.id!=='string'||!/^[0-9a-f]{32}$/.test(p.id)||
       typeof p.anon!=='boolean'||!Number.isSafeInteger(p.at)||!Number.isSafeInteger(p.until)||
       p.at>now+5000||p.until<=now||p.until<=p.at||p.until-p.at>60_000||
       typeof p.key!=='string'||!textOK(p.key)||Buffer.byteLength(p.key)>192||
       (p.source==='semantic'?!/^(?:oz|act|l2):[a-z0-9][a-z0-9:._/-]{0,190}$/.test(p.key):
        p.source!=='text'||p.key!==p.key.normalize('NFKC').toLowerCase().normalize('NFKC').replace(/\p{White_Space}+/gu,' ').trim())||
       sha256(p.key).slice(0,16)!==p.hash||typeof p.publicKey!=='string'||typeof p.sig!=='string')return;
    if(p.type==='line'?!textOK(p.text):!EMOJIS.includes(p.emoji)||!targetOK(p.target))return;
    if(await verify(p.publicKey,p.sig,material(p)))return p;
  }catch{return;}
}

function newRoom(){
  return {seen:new Map(),bursts:new Map(),votes:new Set(),lines:[],stream:[],counts:new Map(),unread:0};
}
function remember(room,packet,now){
  for(const [id,expires] of room.seen)if(expires<=now)room.seen.delete(id);
  const id=packet.publicKey+'/'+packet.id;
  if(room.seen.has(id)||room.seen.size>=4096)return false;
  room.seen.set(id,packet.until);
  return true;
}
function display(room,packet,own,now){
  const {type,anon,id,at,until,publicKey}=packet;
  if(!own){
    const bucket=anon?'anonymous':publicKey;
    for(const [k,times] of room.bursts)if(times.at(-1)<=now-60_000)room.bursts.delete(k);
    const stamps=(room.bursts.get(bucket)||[]).filter(t=>now-t<(anon?60_000:10_000));
    if(stamps.length>=(anon?20:10))return;
    stamps.push(now);room.bursts.set(bucket,stamps);
  }
  const record={id,type,at,until,publicKey,anon,own};
  if(type==='line'){
    room.lines.push({...record,text:packet.text});
    room.lines.sort((a,b)=>a.at-b.at);
    if(room.lines.length>250)room.lines.shift();
    if(!own)room.unread++;
  }else{
    const {target,emoji}=packet,mark=JSON.stringify([publicKey,target,emoji]);
    if(!anon&&(room.votes.has(mark)||room.votes.size>=16_384))return;
    if(!room.counts.has(target)&&room.counts.size>=4096)return;
    if(!anon)room.votes.add(mark);
    const counts=room.counts.get(target)??{};
    counts[emoji]=(counts[emoji]??0)+1;
    room.counts.set(target,counts);
    room.stream.unshift({...record,target,emoji});
    if(room.stream.length>10)room.stream.pop();
  }
}

export class TopicRooms {
  constructor({discovery,clock,people}){
    this.people=people;
    this.discovery=discovery;
    this.transport=discovery.transport;
    this.clock=clock;
    this.rooms=new Map();
    this.tasks=new Set();
    this.abort=new AbortController();
    this.change=event=>{
      if(['beacon.updated','beacon.removed','beacon.geo-resolved'].includes(event.type))this.rooms.delete(event.beaconId);
      if(event.type==='place.left')this.rooms.delete(event.placeId);
    };
    this.receive=frame=>{
      if(this.tasks.size>=48||frame.retain||!frame.payload?.length||frame.payload.length>4096||
         !this.clock.usable()||!discovery.receipt(frame))return;
      const route=parseRoute(frame.topic);
      if(!route||!route.topicHash&&!this.placesOn(frame.topic).length)return;
      const job=this.observe(frame).catch(error=>discovery.emit('diagnostic',{code:'ROOM_RECEIVE',message:error.message}));
      this.tasks.add(job);job.finally(()=>this.tasks.delete(job));
    };
    discovery.on('event',this.change);
    this.transport.on('message',this.receive);
  }
  async stop(){
    this.transport.off('message',this.receive);this.discovery.off('event',this.change);
    this.abort.abort();await Promise.allSettled(this.tasks);this.rooms.clear();
  }
  active(row){
    return row?.intended&&this.discovery.store.data.beacons[row.id]===row&&!this.discovery.pendingWrites.has(row.id)&&
      this.discovery.eligible(row)&&!this.abort.signal.aborted;
  }
  membership(personaId,id){
    const row=this.discovery.store.data.beacons[id];
    requireThat(this.active(row)&&row.personaId===personaId,'ROOM_UNAVAILABLE','Use an active Beacon owned by this Persona.',409);
    return row;
  }
  room(id){
    if(!this.rooms.has(id))this.rooms.set(id,newRoom());
    return this.rooms.get(id);
  }
  read(personaId,id,markRead=false){
    this.membership(personaId,id);
    return this.view(id,markRead);
  }
  view(id,markRead){
    const room=this.room(id);
    if(markRead)room.unread=0;
    return structuredClone({lines:room.lines,stream:room.stream,unread:room.unread,counts:Object.fromEntries(room.counts)});
  }
  // The room of a joined place travels on its semantic route only, never on the wider area routes.
  placeMembership(personaId,id){
    const row=this.people.membership(personaId,id),place=this.people.place(personaId,id);
    requireThat(place.status!=='inactive'&&!this.abort.signal.aborted,'ROOM_UNAVAILABLE','Join the place again with this Persona.',409);
    requireThat(place.room,'ROOM_UNAVAILABLE','The room of a GeoNames place cannot be derived offline.',409);
    return {row,route:place.room.route,identity:this.people.configs[personaId].identity};
  }
  readPlace(personaId,id,markRead=false){
    this.placeMembership(personaId,id);
    return this.view(id,markRead);
  }
  placesOn(path){
    return Object.values(this.people?.placeRows??{}).filter(row=>this.people.roomRoute(row)===path&&
      this.people.joined(row.personaId).includes(row));
  }
  async receivePlace(frame){
    const places=this.placesOn(frame.topic);
    if(!places.length)return;
    const packet=await checkRoom(frame.payload,frame.topic,this.clock.now());
    const now=this.clock.now();
    if(!packet||packet.until<=now||!this.clock.usable()||!this.discovery.receipt(frame))return;
    for(const row of this.placesOn(frame.topic)){
      if(!places.includes(row)||this.people.configs[row.personaId].identity.publicKey===packet.publicKey)continue;
      const room=this.room(row.id);
      if(remember(room,packet,now))display(room,packet,false,now);
    }
  }
  async sendPlace(personaId,id,body){
    const {row,route,identity}=this.placeMembership(personaId,id);
    const line=this.checkMessage(body);
    if(!line&&body.target!=='topic')requireThat(this.people.heardAt(personaId,id).some(person=>
      person.record.token===body.target&&person.paths.includes(route)),
      'INVALID_ROOM_TARGET','The target must be a person heard on this place.');
    return this.deliver({
      paths:[route],identity,line,body,roomId:id,
      fields:{source:'semantic',key:PIN_ROOM_KEY,hash:sha256(PIN_ROOM_KEY).slice(0,16)},
      prefix:path=>parseRoute(path).prefix,
      active:()=>this.people.placeRows[row.id]===row&&this.people.joined(personaId).includes(row)&&!this.abort.signal.aborted,
    });
  }
  async observe(frame){
    if(!parseRoute(frame.topic).topicHash)return this.receivePlace(frame);
    const candidates=Object.values(this.discovery.store.data.beacons).filter(row=>this.active(row)&&beaconPaths(row).includes(frame.topic));
    if(!candidates.length)return;
    const packet=await checkRoom(frame.payload,frame.topic,this.clock.now());
    const now=this.clock.now();
    if(!packet||packet.until<=now||!this.clock.usable()||!this.discovery.receipt(frame))return;
    for(const row of candidates){
      if(!this.active(row)||row.topic.key!==packet.key||row.topic.source!==packet.source||row.identity.publicKey===packet.publicKey)continue;
      const room=this.room(row.id);
      if(remember(room,packet,now))display(room,packet,false,now);
    }
  }
  checkMessage(body){
    onlyKeys(body,['text','emoji','target'],'room message');
    const line=Object.hasOwn(body,'text');
    requireThat(line?Object.keys(body).length===1&&textOK(body.text):
      EMOJIS.includes(body.emoji)&&targetOK(body.target),'INVALID_ROOM_MESSAGE','Send a line of up to 500 UTF-8 bytes or a supported emoji and target.');
    return line;
  }
  async send(personaId,id,body){
    const row=this.membership(personaId,id);
    const line=this.checkMessage(body);
    const paths=beaconPaths(row);
    if(!line&&body.target!=='topic')requireThat(this.discovery.peers(personaId,{topicId:row.topic.key}).some(peer=>
      peer.event.token===body.target&&Object.keys(peer.sources).some(path=>paths.includes(path))),
      'INVALID_ROOM_TARGET','The target must be a peer on this Topic and route.');
    return this.deliver({
      paths,identity:row.identity,line,body,roomId:id,
      fields:{source:row.topic.source,key:row.topic.key,hash:row.topic.hash},
      prefix:path=>parseRoute(path).cell,
      active:()=>this.active(row),
    });
  }
  async deliver({paths,identity,line,body,roomId,fields,prefix,active}){
    requireThat(this.clock.usable(),'CLOCK_UNAVAILABLE','Protocol time is unavailable.',503);
    const copies=this.transport.status().flatMap(s=>paths.map(topic=>({topic,server:s.id,generation:s.generation,connection:s.lastConnection})))
      .filter(copy=>this.discovery.receipt(copy));
    requireThat(copies.length,'ROOM_UNAVAILABLE','Wait for a confirmed route subscription.',409);
    const at=this.clock.now(),eventId=randomBytes(16).toString('hex'),privateKey=await signer(identity);
    const packets=await Promise.all(copies.map(async copy=>{
      const draft={kind:'OZ_ROOM',v:'oz-room-1',type:line?'line':'emoji',...fields,prefix:prefix(copy.topic),
        id:eventId,publicKey:identity.publicKey,anon:false,
        at,until:at+60_000,...(line?{text:body.text}:{emoji:body.emoji,target:body.target})};
      return {...draft,sig:await sign(privateKey,material(draft))};
    }));
    const results=await Promise.allSettled(copies.map(async(copy,i)=>{
      if(!active()||!this.discovery.receipt(copy)||!this.clock.usable()||this.clock.now()>=packets[i].until)return false;
      const receipt=await this.transport.publish(copy.topic,JSON.stringify(packets[i]),{server:copy.server,qos:0,retain:false,signal:this.abort.signal});
      return receipt.status==='sent';
    }));
    const sent=results.filter(r=>r.status==='fulfilled'&&r.value).length;
    requireThat(sent,'ROOM_UNAVAILABLE','No current route accepted the line or reaction.',503);
    if(active())display(this.room(roomId),packets[0],true,this.clock.now());
    return {id:eventId,at,sent,routes:copies.length};
  }
}

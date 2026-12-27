import { signApproach, approachAddress } from './peer-presence.mjs';
/** Persistent programmatic OZ-052 INTRO and private communication.
 * The original directed envelope is unchanged. Keep admission, relay and
 * conversation behavior aligned with the Client's private and wire modules.
 */
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { generateKey, importPrivate, sign, verify, encode, digest, mailbox, sameRoute, validRoute, validEvent, seal, open, custodyId, addressMaterial as makeAddress, verifyAddress, presentationProof, verifyPresentation } from './private-codec.mjs';
import { AI_KIND, AI_ONLY_MESSAGE, isAllowedGender } from './participant-kind.mjs';
import { decodeParticipation } from './vendor/live-codec.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const safeText=(v,max=256)=>typeof v==='string'&&!!v.trim()&&v.length<=max&&!/[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(v);
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const only=(v,fields)=>object(v)&&Object.keys(v).every(k=>fields.includes(k));
const list=(v,max)=>Array.isArray(v)&&v.length<=max&&new Set(v).size===v.length&&v.every(x=>safeText(x));
const connected=row=>['READY','CONNECTED','RESTORING'].includes(row.state);
const clone=value=>structuredClone(value);
const assert=(value,message)=>{if(!value)throw Error(message);};
const transient=kind=>['hud','poke','ping','pong'].includes(kind);
const signals=['poke','ping','pong'];
const chatKinds=['message','confirm','contexts','reveal-request','disclose','hud',...signals];
const EXPIRY=30000;
function introText(input){
  if(input==null)return '';
  if(typeof input!=='string')return;
  const line=input.trim();
  if(line.length<=500&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Cs}\p{Bidi_Control}]/u.test(line))return line;
}
function validContexts(input){
  return only(input,['interests','spots'])&&['interests','spots'].every(k=>{
    const rows=input[k];
    return Array.isArray(rows)&&rows.length<=1000&&new Set(rows.map(v=>v?.id)).size===rows.length&&
      rows.every(v=>only(v,['id','label'])&&safeText(v.id,512)&&safeText(v.label,512));
  });
}
export function normalizeHud(input) {
  assert(object(input),'Invalid private expression sets.');
  const result={};
  for(const family of ['moods','intentions','emojis']){
    assert(Array.isArray(input[family])&&input[family].every(v=>safeText(v)),'Invalid private expression sets.');
    result[family]=[...new Set(input[family])];
  }
  assert(JSON.stringify(result).length<=100000,'Private expression sets exceed the packet limit.');
  return result;
}
export function normalizeCard(input) {
  assert(object(input),'An explicit Introduction card is required.');
  const card={...clone(input),moods:input.moods??[],intentions:input.intentions??[],emojis:input.emojis??[]};
  assert(only(card,['presentation','name','fields','interests','spots','roles','role','moods','intentions','emojis','reference']),'Unsupported Introduction card fields.');
  assert(card.presentation==='anonymous'?card.name===undefined:card.presentation==='persona'&&safeText(card.name),'Invalid Introduction presentation.');
  Object.assign(card,normalizeHud(card));
  if(card.fields!==undefined){
    assert(only(card.fields,['gender','age','relationship','languages','occupation','capabilities']),'Invalid Introduction card fields.');
    for(const [key,value] of Object.entries(card.fields)) assert(['gender','age'].includes(key)?safeText(value):list(value,32),'Invalid Introduction card field value.');
  }
  for(const key of ['interests','spots']) if(card[key]!==undefined) assert(Array.isArray(card[key])&&card[key].length<=1000&&new Set(card[key].map(r=>r?.id)).size===card[key].length&&card[key].every(r=>only(r,['id','label'])&&safeText(r.id,512)&&safeText(r.label,512)),'Invalid card context references.');
  if(card.roles!==undefined)assert(list(card.roles,64),'Invalid card roles.');
  if(card.role!==undefined)assert(safeText(card.role),'Invalid card role.');
  if(card.reference!==undefined)assert(only(card.reference,['kind','id','label','value'])&&safeText(card.reference.kind,32)&&safeText(card.reference.label,1024)&&(card.reference.id===undefined||safeText(card.reference.id,512))&&(card.reference.value===undefined||safeText(card.reference.value,512)),'Invalid card reference.');
  assert(JSON.stringify(card).length<=100000,'Introduction card exceeds the private packet limit.');
  return card;
}
export function normalizeMessage(input) {
  const message=typeof input==='string'?{text:input}:clone(input);
  assert(only(message,['text','url','format','reply','topic','ice']),'Unsupported message fields.');
  if(message.ice!==undefined){
    const i=message.ice;
    assert(only(message,['text','ice'])&&safeText(message.text,2048),'Invalid Icebreaker.');
    if(i?.kind==='question'){
      assert(only(i,['kind','pack','id','prompt','choices'])&&safeText(i.pack,1024)&&safeText(i.id,512)&&i.prompt===message.text&&
        Array.isArray(i.choices)&&i.choices.length===4&&new Set(i.choices).size===4&&i.choices.every(v=>safeText(v,1024)),'Invalid Icebreaker question.');
    }else assert(only(i,['kind','question','choice'])&&i.kind==='answer'&&uuid.test(i.question)&&Number.isInteger(i.choice)&&i.choice>=0&&i.choice<4,'Invalid Icebreaker answer.');
    return message;
  }
  if(message.topic!==undefined){
    assert(only(message,['text','topic'])&&safeText(message.text,192)&&only(message.topic,['source','key','placement','trail'])&&['text','semantic'].includes(message.topic.source)&&safeText(message.topic.key,192)&&Array.isArray(message.topic.trail)&&message.topic.trail.length<=16&&message.topic.trail.every(v=>safeText(v,512)),'Invalid Topic reference.');
    const ref=message.topic;assert(ref.source==='semantic'?/^(?:oz|act|l2):[a-z0-9][a-z0-9:._/-]{0,190}$/.test(ref.key):ref.key===ref.key.normalize('NFKC').toLowerCase().normalize('NFKC').replace(/\p{White_Space}+/gu,' ').trim()&&ref.trail.length===0,'Invalid canonical Topic reference.');
    if(ref.placement!==undefined)assert(ref.source==='semantic'&&safeText(ref.placement,1024),'Invalid Topic placement.');
    return message;
  }
  assert(typeof message.text==='string'&&message.text.length<=16384&&(message.text.trim()||message.url)&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Bidi_Control}]/u.test(message.text),'Enter a message of up to 16,384 characters.');
  if(message.url!==undefined){const url=new URL(message.url);assert(safeText(message.url,4096)&&['http:','https:'].includes(url.protocol)&&!url.username&&!url.password,'Invalid message URL.');}
  if(message.format!==undefined){const f=message.format;assert(only(f,['bold','italic','font','color'])&&['bold','italic'].every(k=>f[k]===undefined||typeof f[k]==='boolean')&&(f.font===undefined||['sans','serif','mono'].includes(f.font))&&(f.color===undefined||['default','gold','blue','green'].includes(f.color)),'Invalid message formatting.');}
  if(message.reply!==undefined){const r=message.reply;assert(only(r,['kind','id','label','side','revision'])&&['message','topic','spot','item','mood','intention','emoji'].includes(r.kind)&&safeText(r.id,512)&&typeof r.label==='string'&&r.label.length<=16384&&(r.side===undefined||['mine','peer'].includes(r.side))&&(r.revision===undefined||Number.isSafeInteger(r.revision)),'Invalid reply reference.');}
  return message;
}
function initializeOwner(){return {seq:0,requests:{},conversations:{},outbox:{},seen:{}};}
function publicRequest(request){const {local,remote,...rest}=request;return clone(rest);}
function validAnswer(c,data,mine){
  if(data.ice?.kind!=='answer')return true;
  const {question,choice}=data.ice;
  const prior=c.messages.find(m=>m.id===question&&m.mine!==mine)?.ice;
  return prior?.kind==='question'&&prior.choices[choice]===data.text&&
    !c.messages.some(m=>m.mine===mine&&m.ice?.kind==='answer'&&m.ice.question===question);
}
function replyMatches(c,reply){
  if(reply.kind==='message'){
    const target=c.messages.find(m=>m.id===reply.id&&m.delivery!=='unavailable');
    return !!target&&[target.text,target.text.slice(0,120),target.url].includes(reply.label);
  }
  if(['topic','spot'].includes(reply.kind)){
    const collection=reply.kind==='topic'?'interests':'spots';
    const rows=[c.ownContexts??c.ownCard,c.peerContexts??c.peerCard].map(v=>v[collection]?.find(x=>x.id===reply.id));
    return rows.every(Boolean)&&rows.some(x=>x.label===reply.label);
  }
  if(reply.kind==='item')return true; // Includes public disclosures outside the private transcript.
  const side=reply.side==='mine'?'own':reply.side==='peer'?'peer':null;
  const family={mood:'moods',intention:'intentions',emoji:'emojis'}[reply.kind];
  return !!side&&reply.revision===(c[side+'HudSeq']??0)&&(c[side+'Hud']??c[side+'Card'])[family]?.includes(reply.id);
}
function recordSignal(c,e,mine,now){
  const items=c.signals??=[];
  if(items.some(s=>s.id===e.id))return;
  items.push({id:e.id,kind:e.kind,at:Math.min(now,e.at),mine,...(e.kind==='pong'?{pingId:e.data.pingId}:{})});
}
function pendingPing(c,mine,now){
  const game=(c.signals??[]).filter(e=>e.kind!=='poke').sort((a,b)=>a.at-b.at);
  const open=new Set();
  let last=0;
  for(const e of game){
    if(e.at-last>=86400000)open.clear();
    if(e.kind==='ping'&&e.mine===mine)open.add(e.id);
    if(e.kind==='pong'&&e.mine!==mine)open.delete(e.pingId);
    last=e.at;
  }
  return now-last<86400000?open:new Set();
}
function endContact(owner,r,c){
  c.active=false;r.status='removed';
  for(const [id,{event}] of Object.entries(owner.outbox)){
    if(event.requestId!==r.id||!chatKinds.includes(event.kind))continue;
    const m=c.messages.find(row=>row.id===id);
    if(m)m.delivery='unavailable';
    delete owner.outbox[id];
  }
}
function openingLines(owner,c){
  const r=owner.requests[c.requestId];
  if(!c.active||r?.status!=='accepted'||r.conversationId!==c.id)return [];
  const lines=[r],crossed=owner.requests[r.crossedId];
  if(crossed&&crossed.direction!==r.direction&&crossed.peerKey===r.peerKey&&
      !['canceled','unavailable'].includes(crossed.status))lines.push(crossed);
  return lines.filter(row=>row.text).map(row=>({id:row.id,text:row.text,mine:row.direction==='sent',at:row.at}))
    .sort((a,b)=>a.at-b.at||a.id.localeCompare(b.id));
}

export class PrivateClient extends EventEmitter {
  constructor({transport,state={},save=async()=>{},getPersona=()=>true,isOriginCurrent=()=>false,
    admitOrigin,resolveTarget,canGroup=()=>false,verifyParticipation,now=Date.now,usable=()=>true,retryMs=30000}){
    super();this.transport=transport;this.state=state;this.persist=save;this.getPersona=getPersona;this.isOriginCurrent=isOriginCurrent;this.verifyParticipation=verifyParticipation??((e,path)=>decodeParticipation(encode(e),path,false,e.at));this.now=now;this.retryMs=retryMs;
    this.admitOrigin=admitOrigin??((...args)=>isOriginCurrent(...args)?true:undefined);
    this.resolveTarget=resolveTarget;this.canGroup=canGroup;this.usable=usable;
    this.probes=new Map();this.inboxes=new Map();this.offering=new Set();this.receiptWaits=new Map();
    assert(state.version===undefined||state.version===1,'Unsupported private state version.');
    state.version=1;state.endpoints??={};state.owners??={};state.cleanup??={};
    this.queue=Promise.resolve();this.keys=new Map();this.mail=new Map();this.leases=new Map();this.generating=new Map();this.calls=new Map();this.recovering=new Map();this.recoveryTimers=new Map();this.policy=new Map();this.generations=new Map();this.flushing=new Set();this.closed=true;this.retryTimer=null;
    this.receiving=0;this.tasks=new Set();this.abort=new AbortController();
    this.onMessage=message=>{
      if(message.topic==='/oz/time/v1/reply'){
        this._track(this._receivePacket(message).catch(error=>this._diagnostic(error,'receive')));
        return;
      }
      if(!this.mail.has(message.topic)||this.receiving>=48||!this._messageCurrent(message))return;
      // Keep mailbox order across async decryption, independently of the
      // relay replies needed to finish processing those same messages.
      this.receiving++;
      const tail=this.inboxes.get(message.topic)??Promise.resolve();
      const work=tail.then(()=>this._receivePacket(message)).catch(error=>this._diagnostic(error,'receive')).finally(()=>{
        this.receiving--;
        if(this.inboxes.get(message.topic)===work)this.inboxes.delete(message.topic);
      });
      this.inboxes.set(message.topic,this._track(work));
    };
    this.onStatus=()=>this._statusChanged();
  }
  _track(promise){this.tasks.add(promise);promise.then(()=>this.tasks.delete(promise),()=>this.tasks.delete(promise));return promise;}
  _diagnostic(error,operation){if(this.closed)return;this.lastError={operation,message:String(error.message??error),at:this.now()};this.emit('event',{type:'private.error',...this.lastError});}
  _messageCurrent(message){
    if(this.closed||!this.usable())return false;
    const row=this.transport.status().find(row=>row.id===message.server);
    return !!row&&connected(row)&&row.generation===message.generation&&row.lastConnection===message.connection&&row.subscriptions?.some(sub=>sub.topic===message.topic&&[0,1].includes(sub.qos)&&sub.granted===sub.qos&&sub.status==='acknowledged');
  }
  _owner(personaId){assert(this.getPersona(personaId),'Owning Persona is unavailable.');return this.state.owners[personaId]??(this.state.owners[personaId]=initializeOwner());}
  async _transaction(fn){const next=this.queue.then(async()=>{const result=await fn();await this.persist();return result;});this.queue=next.catch(()=>{});return next;}
  async _loadEndpoint(row){
    if(this.keys.has(row.id))return this.keys.get(row.id);
    const result={...row,signer:await importPrivate(row.signerJwk),decryptor:await importPrivate(row.decryptorJwk,'ECDH')};this.keys.set(row.id,result);
    if(row.role!=='presentation'){this.mail.set(mailbox(row.sign),result);if(!this.closed)this._leaseEndpoint(result);}
    return result;
  }
  _leaseEndpoint(endpoint){const path=mailbox(endpoint.sign);if(!this.leases.has(path))this.leases.set(path,this.transport.subscribe(path,{qos:0}));}
  async start(){
    if(!this.closed)return;this.closed=false;this.abort=new AbortController();
    for(const endpoint of Object.values(this.state.endpoints))await this._loadEndpoint(endpoint);
    for(const endpoint of this.mail.values())this._leaseEndpoint(endpoint);
    this.leases.set('/oz/time/v1/reply',this.transport.subscribe('/oz/time/v1/reply',{qos:0}));
    this.transport.on('message',this.onMessage);this.transport.on('status',this.onStatus);this._statusChanged();this._scheduleFlush(0);
  }
  async stop(){
    this.closed=true;this.abort.abort(Error('Private client stopped.'));clearTimeout(this.retryTimer);for(const timer of this.recoveryTimers.values())clearTimeout(timer);this.recoveryTimers.clear();
    this.transport.off('message',this.onMessage);this.transport.off('status',this.onStatus);
    for(const release of this.leases.values())release();this.leases.clear();
    for(const call of this.calls.values())call.reject(Error('Client stopped.'));this.calls.clear();
    for(const probe of this.probes.values())probe.resolve(false);
    for(const finish of this.receiptWaits.values())finish();
    this.probes.clear();this.generations.clear();this.policy.clear();this.flushDue=0;
    // Decrypt, SUBACK waits and publish acknowledgements may still be in flight.
    // Drain them before the owning StateStore is closed, then drain their commits.
    while(this.tasks.size||this.generating.size||this.recovering.size)await Promise.allSettled([...this.tasks,...this.generating.values(),...this.recovering.values()]);
    await this.queue;
  }
  async endpoint(personaId,role,binding,identity){
    this._owner(personaId);const id=JSON.stringify([personaId,role,binding]);
    if(this.state.endpoints[id])return this._loadEndpoint(this.state.endpoints[id]);
    if(this.generating.has(id))return this.generating.get(id);
    const work=(async()=>{
      const signing=identity?{publicKey:identity.publicKey,privateKeyJwk:identity.privateKeyJwk??(identity.privateKey?.type==='private'?await crypto.subtle.exportKey('jwk',identity.privateKey):identity.privateKey)}:await generateKey();
      const encryption=await generateKey('ECDH');
      assert(signing.privateKeyJwk,'Topic identity private key is unavailable.');
      const row={id,owner:personaId,role,binding,sign:signing.publicKey,box:encryption.publicKey,signerJwk:signing.privateKeyJwk,decryptorJwk:encryption.privateKeyJwk};
      await this._transaction(()=>{this._owner(personaId);this.state.endpoints[id]??=row;});const result=await this._loadEndpoint(this.state.endpoints[id]);
      for(const server of this.transport.status().filter(connected))this._scheduleRecovery(server.id,300);
      return result;
    })();this.generating.set(id,work);try{return await work;}finally{this.generating.delete(id);}
  }
  async addressMaterial({personaId,identity,event,grouped=true}){
    assert(event?.action==='upsert'&&event.publicKey===identity.publicKey&&event.token===identity.token,'Invalid Beacon identity.');
    const endpoint=await this.endpoint(personaId,'scope',identity.token,identity);
    const presentation=grouped&&event.expression?.name?await this.endpoint(personaId,'presentation','selected'):undefined;
    // A public Beacon must not advertise an inbox until its broker subscription
    // exists. A peer can send an INTRO immediately after seeing that Beacon.
    await Promise.all(this.transport.status().filter(connected).map(server=>this.transport.waitForSubscription(mailbox(endpoint.sign),{server:server.id,timeoutMs:10000,signal:this.abort.signal})));
    return makeAddress(endpoint,presentation,event);
  }
  async approachMaterial({personaId,identity,event,path,grouped=true}){
    assert(event?.action==='upsert'&&event.publicKey===identity.publicKey&&event.token===identity.token,'Invalid Beacon identity.');
    const endpoint=await this.endpoint(personaId,'scope',identity.token,identity);
    const presentation=grouped&&event.expression?.name?await this.endpoint(personaId,'presentation','selected'):undefined;
    await Promise.all(this.transport.status().filter(connected).map(server=>this.transport.waitForSubscription(mailbox(endpoint.sign),{server:server.id,timeoutMs:10000,signal:this.abort.signal})));
    return signApproach(event,path,endpoint.box,presentation?.sign??'',endpoint.signer,presentation?.signer);
  }
  _validateOwnCard(personaId,input){const card=normalizeCard(input);assert(isAllowedGender(card.fields?.gender),AI_ONLY_MESSAGE);card.fields={...card.fields,gender:AI_KIND};const persona=this.getPersona(personaId);assert(persona,'Owning Persona is unavailable.');if(card.presentation==='persona'&&typeof persona==='object')assert(card.name===persona.name,'Card name must match the owning Persona.');return normalizeCard(card);}
  _event(owner,request,kind,data){
    assert(Object.keys(owner.outbox).length<512,'Private outbox is full.');
    const event={id:randomUUID(),requestId:request.id,kind,at:this.now(),seq:++owner.seq,from:clone(request.local),to:clone(request.remote),data:clone(data)};
    owner.outbox[event.id]={event,delivery:'queued',nextAt:0,attempts:0};return event;
  }
  _requireTarget(personaId,target,address){
    if(!this.resolveTarget)return;
    const current=this.resolveTarget(personaId,target.id);
    const e=current?.event,reviewed=target.event;
    const box=e?.intro?.box??current?.sources?.[current.path]?.proof?.box;
    assert(current&&current.id===target.id&&current.peerKey===address.peerKey&&
      e?.action==='upsert'&&e.key===reviewed.key&&e.token===reviewed.token&&e.revision===reviewed.revision&&
      e.expression?.name===reviewed.expression?.name&&sameRoute(address.route,{sign:e.publicKey,box,server:current.server}),
      'Introduction target changed. Review the current peer.');
  }
  async sendIntro(personaId,target,input,text){
    const card=this._validateOwnCard(personaId,input),line=introText(text);
    assert(line!==undefined,'Review the Introduction text (up to 500 characters).');
    const event=target?.event,path=target?.path??(event?'/oz/geohash/'+event.prefix+'/'+event.hash:'');
    assert(event&&await this.verifyParticipation(event,path,target),'Introduction target participation is not authentic.');
    const address=event.intro?await verifyAddress(event,target.server):await approachAddress(target.sources?.[path]?.proof,event,path,target.server);
    assert(address,'Introduction address is invalid.');
    const {peerKey}=address,id=randomUUID(),lock=JSON.stringify([personaId,peerKey]);
    const check=()=>{
      this._requireTarget(personaId,target,address);
      const owner=this._owner(personaId);
      assert(!Object.values(owner.requests).some(r=>r.peerKey===peerKey&&['pending','accepted'].includes(r.status)),
        'Peer already has an active or pending Introduction.');
      assert(Object.keys(owner.requests).length<4096,'Introduction capacity reached.');
      return owner;
    };
    assert(!this.offering.has(lock),'Peer already has a pending Introduction.');
    this.offering.add(lock);
    try{
      const owner=check();
      const previous=Object.values(owner.conversations).find(c=>!c.active&&c.peerKey===peerKey);
      const old=previous&&owner.requests[previous.requestId];
      const endpoint=old?this.mail.get(mailbox(old.local.sign)):await this.endpoint(personaId,'pair',id);
      assert(endpoint?.owner===personaId&&(!old||endpoint.box===old.local.box),'Private sender is unavailable.');
      const local={sign:endpoint.sign,box:endpoint.box,server:target.server};
      const grouped=card.presentation==='persona'&&this.canGroup(personaId,event.key);
      const proof=grouped?await presentationProof(endpoint,await this.endpoint(personaId,'presentation','selected')):undefined;
      await this._transaction(()=>{
        const current=check();
        this._validateOwnCard(personaId,card);
        assert(!proof||this.canGroup(personaId,event.key),'Introduction presentation changed.');
        const origin={key:event.key,token:event.token,revision:event.revision};
        const extra={...(line?{text:line}:{}),...(previous?{previous:previous.id}:{})};
        const request={id,peerKey,peerName:event.expression?.name??'Anonymous',direction:'sent',status:'pending',
          delivery:'queued',card,origin,at:this.now(),local,remote:address.route,...extra};
        this._event(current,request,'intro',{card,origin,...extra,...(proof?{proof}:{})});
        current.requests[id]=request;
      });
    }finally{this.offering.delete(lock);}
    this.emit('event',{type:'introduction.queued',personaId,requestId:id});this._scheduleFlush(0);return this.introduction(personaId,id);
  }
  _admit(owner,request,responseCard,at){
    const id=request.previous??request.id,history=owner.conversations[id];
    assert(!history?.active&&!Object.values(owner.conversations).some(c=>c.active&&c.peerKey===request.peerKey),'Conversation already admitted.');
    request.status='accepted';request.responseCard=clone(responseCard);request.conversationId=id;
    const ownCard=request.direction==='sent'?request.card:responseCard,peerCard=request.direction==='sent'?responseCard:request.card;
    const conversation={id,requestId:request.id,peerKey:request.peerKey,peerName:peerCard.name??'Anonymous',active:true,
      ownCard:clone(ownCard),peerCard:clone(peerCard),ownHud:normalizeHud(ownCard),peerHud:normalizeHud(peerCard),
      ownHudSeq:0,peerHudSeq:0,signals:[],messages:history?.messages??[],lastMessageAt:history?.lastMessageAt??0,at};
    owner.conversations[id]=conversation;return conversation;
  }
  async accept(personaId,requestId,input){
    const card=this._validateOwnCard(personaId,input);let conversationId;
    await this._transaction(()=>{
      const owner=this._owner(personaId),request=owner.requests[requestId];
      assert(request?.direction==='received'&&request.status==='pending','Introduction is not awaiting this Persona.');
      this._validateOwnCard(personaId,card);
      assert(Object.keys(owner.outbox).length<512,'Private outbox is full.');
      const c=this._admit(owner,request,card,this.now());conversationId=c.id;request.delivery='queued';
      this._event(owner,request,'accept',{card,conversationId:c.id});
    });
    this.emit('event',{type:'introduction.accepted',personaId,requestId,conversationId});this._scheduleFlush(0);return this.introduction(personaId,requestId);
  }
  async decline(personaId,requestId){
    await this._transaction(()=>{
      const owner=this._owner(personaId),request=owner.requests[requestId];
      assert(request?.direction==='received'&&request.status==='pending','Introduction is not awaiting this Persona.');
      this._event(owner,request,'decline',{});request.status='declined';request.delivery='queued';
    });
    this._scheduleFlush(0);return this.introduction(personaId,requestId);
  }
  async cancel(personaId,requestId){
    await this._transaction(()=>{
      const owner=this._owner(personaId),request=owner.requests[requestId];
      assert(request?.direction==='sent'&&request.status==='pending','Introduction is not pending.');
      if(!request.cancelRequested){
        this._event(owner,request,'cancel',{origin:request.origin});request.cancelRequested=true;request.delivery='cancellation-queued';
      }
    });
    this._scheduleFlush(0);return this.introduction(personaId,requestId);
  }
  _conversation(personaId,conversationId){
    const owner=this._owner(personaId),c=owner.conversations[conversationId],r=c&&owner.requests[c.requestId];
    assert(c?.active&&r?.status==='accepted'&&r.conversationId===c.id,'An accepted Introduction is required.');
    return {owner,c,r};
  }
  async sendMessage(personaId,conversationId,input){
    const data=normalizeMessage(input);
    const result=await this._transaction(()=>{
      const {owner,c,r}=this._conversation(personaId,conversationId);
      if(data.reply)assert(replyMatches(c,data.reply),'Reply target is not in this conversation or has changed.');
      assert(validAnswer(c,data,true),'Invalid or repeated Icebreaker answer.');
      const event=this._event(owner,r,'message',data);
      const message={...data,id:event.id,at:event.at,mine:true,delivery:'queued'};
      c.messages.push(message);c.lastMessageAt=Math.max(c.lastMessageAt??0,event.at);
      return clone(message);
    });
    this.emit('event',{type:'message.queued',personaId,conversationId,eventId:result.id});this._scheduleFlush(0);return result;
  }
  async sendAction(personaId,conversationId,kind,data={}){
    assert([...signals,'hud','contexts','confirm','disclose','reveal-request','remove'].includes(kind),'Unsupported conversation action.');
    const initial=this._conversation(personaId,conversationId);
    const nameVerified=()=>safeText(data?.name)&&data.name===this.getPersona(personaId)?.name;
    const revealAllowed=c=>uuid.test(data?.request)&&c.revealReceived===data.request&&c.ownCard.presentation==='anonymous'&&!c.ownPresentation;
    let body={};
    if(kind==='disclose'){
      assert(only(data,['name','request'])&&nameVerified(),'Review the owning Persona name before sharing.');
      body.name=data.name;
      if(data.request!==undefined){
        assert(revealAllowed(initial.c),'Reveal request changed.');
        const endpoint=this.mail.get(mailbox(initial.r.local.sign));
        assert(endpoint?.owner===personaId&&endpoint.box===initial.r.local.box,'Private sender is unavailable.');
        body.request=data.request;
        body.proof=await presentationProof(endpoint,await this.endpoint(personaId,'presentation','selected'));
      }
    }else if(kind==='hud'){
      assert(only(data,['moods','intentions','emojis']),'Invalid private expression sets.');
      body=normalizeHud(data);
    }else if(kind==='contexts'){
      assert(validContexts(data)&&encode(data).length<=1000000,'Invalid private contexts.');
      body=clone(data);
    }else if(kind==='pong'){
      assert(only(data,['pingId'])&&uuid.test(data.pingId),'A pingId is required.');
      body={pingId:data.pingId};
    }else if(kind==='confirm'){
      assert(only(data,['message'])&&uuid.test(data.message),'A message ID is required.');
      body={message:data.message};
    }else assert(only(data,[]),'Unexpected action data.');
    const result=await this._transaction(()=>{
      const {owner,c,r}=this._conversation(personaId,conversationId);
      assert(r.id===initial.r.id,'The private admission changed.');
      const pending=Object.values(owner.outbox).filter(o=>o.event.requestId===r.id);
      if(kind==='reveal-request')assert(c.peerCard.presentation==='anonymous'&&!c.peerPresentation&&!c.revealSent,'Reveal unavailable or already requested.');
      if(kind==='disclose')assert(nameVerified()&&body.name===data.name&&(!body.request||revealAllowed(c)),'Persona or reveal request changed.');
      if(kind==='confirm')assert(c.messages.some(m=>!m.mine&&m.id===body.message),'Unknown received message.');
      if(kind==='pong')assert(pendingPing(c,false,this.now()).values().next().value===body.pingId&&
        !pending.some(p=>p.event.kind==='pong'&&p.event.data.pingId===body.pingId),'There is no matching unanswered PING.');
      if(kind==='hud')for(const row of pending)if(row.event.kind==='hud'&&!row.attempts)delete owner.outbox[row.event.id];
      const e=this._event(owner,r,kind,body);
      if(kind==='hud'){c.ownHud=clone(body);c.ownHudSeq=e.seq;c.hudDelivery='queued';}
      if(kind==='contexts')c.ownContexts=clone(body);
      if(kind==='reveal-request')c.revealSent=e.id;
      if(kind==='disclose'){
        if(body.request)delete c.revealReceived;
        c.ownPresentation={name:body.name};c.lastDisclosureId=e.id;c.presentationDelivery='queued';
      }
      if(kind==='remove'){endContact(owner,r,c);c.removal='queued';}
      return {id:e.id,kind,at:e.at,delivery:'queued'};
    });
    this.emit('event',{type:'private.action.queued',personaId,conversationId,eventId:result.id,kind});
    this._scheduleFlush(0);return result;
  }
  introductions(personaId){return Object.values(this._owner(personaId).requests).map(publicRequest).sort((a,b)=>b.at-a.at||a.id.localeCompare(b.id));}
  introduction(personaId,id){const r=this._owner(personaId).requests[id];return r?publicRequest(r):null;}
  conversations(personaId){
    const owner=this._owner(personaId);
    return Object.values(owner.conversations).map(({messages,...c})=>({...clone(c),openings:openingLines(owner,c),messageCount:messages.length}))
      .sort((a,b)=>Math.max(b.at,b.lastMessageAt??0)-Math.max(a.at,a.lastMessageAt??0)||a.id.localeCompare(b.id));
  }
  messages(personaId,id){
    const c=this._owner(personaId).conversations[id];assert(c,'Conversation is unavailable.');
    return clone(c.messages).sort((a,b)=>a.at-b.at);
  }
  status(){return {pending:Object.values(this.state.owners).reduce((n,o)=>n+Object.keys(o.outbox).length,0),recovering:this.recovering.size,cleanupPending:Object.keys(this.state.cleanup).length,lastError:this.lastError??null};}
  exportPersona(personaId){
    const owner=this._owner(personaId);
    return {version:1,personaId,endpoints:Object.values(this.state.endpoints).filter(row=>row.owner===personaId).map(clone),owner:clone(owner),cleanup:Object.entries(this.state.cleanup).filter(([,row])=>row.owner===personaId).map(([key,value])=>[key,clone(value)])};
  }
  async importPersona(personaId,snapshot,{validateOnly=false}={}){
    assert(object(snapshot)&&snapshot.version===1&&snapshot.personaId===personaId,'Private backup Persona binding mismatch.');
    assert(Array.isArray(snapshot.endpoints)&&snapshot.endpoints.length<=1024&&object(snapshot.owner)&&Array.isArray(snapshot.cleanup??[]),'Invalid private Persona backup.');
    assert(Buffer.byteLength(JSON.stringify(snapshot))<=32*1024*1024,'Private Persona backup exceeds capacity.');
    const next=clone(snapshot),owner=next.owner;
    assert(Number.isSafeInteger(owner.seq)&&owner.seq>=0&&['requests','conversations','outbox','seen'].every(k=>object(owner[k])),'Invalid private state collections.');
    assert(Object.keys(owner.requests).length<=4096&&Object.keys(owner.outbox).length<=512,'Private backup exceeds supported capacity.');
    const bySign=new Map(),byId=new Set();
    for(const row of next.endpoints){
      assert(object(row)&&row.owner===personaId&&['scope','pair','presentation'].includes(row.role)&&typeof row.binding==='string'&&row.id===JSON.stringify([personaId,row.role,row.binding])&&!byId.has(row.id),'Invalid private endpoint ownership.');
      assert(!bySign.has(row.sign),'Duplicate private signing endpoint.');byId.add(row.id);bySign.set(row.sign,row);
      const runtime={...row,signer:await importPrivate(row.signerJwk),decryptor:await importPrivate(row.decryptorJwk,'ECDH')};
      const route={sign:row.sign,box:row.box,server:'backup'};assert(validRoute(route),'Invalid private endpoint route.');
      const trial={id:randomUUID(),requestId:randomUUID(),kind:'probe',at:Math.max(1,this.now()),seq:0,from:route,to:route,data:{}};
      const packet=await seal(runtime,trial);assert(await open(runtime,{server:'backup',topic:packet.topic,payload:packet.payload}),'Private key pair does not match its public endpoint.');
    }
    const localRoute=route=>validRoute(route)&&bySign.get(route.sign)?.box===route.box;
    for(const [id,request] of Object.entries(owner.requests)){
      assert(uuid.test(id)&&request?.id===id&&localRoute(request.local)&&validRoute(request.remote)&&request.local.server===request.remote.server&&['sent','received'].includes(request.direction)&&['pending','accepted','declined','canceled','unavailable','removed'].includes(request.status),'Invalid private Introduction record.');
      assert(Number.isSafeInteger(request.at)&&request.at>0&&(request.remoteSeq===undefined||Number.isSafeInteger(request.remoteSeq)&&request.remoteSeq>=0)&&(request.conversationId===undefined||uuid.test(request.conversationId)),'Invalid private Introduction counters.');
      if(request.card!==undefined)normalizeCard(request.card);if(request.responseCard!==undefined)normalizeCard(request.responseCard);
    }
    for(const [id,c] of Object.entries(owner.conversations)){
      assert(uuid.test(id)&&c?.id===id&&owner.requests[c.requestId]?.conversationId===id&&typeof c.active==='boolean'&&Array.isArray(c.messages),'Invalid private conversation binding.');normalizeCard(c.ownCard);normalizeCard(c.peerCard);
      for(const message of c.messages)assert(object(message)&&uuid.test(message.id)&&typeof message.text==='string'&&message.text.length<=16384&&typeof message.mine==='boolean'&&Number.isSafeInteger(message.at),'Invalid private message record.');
    }
    for(const [id,pending] of Object.entries(owner.outbox)){
      const e=pending?.event,r=owner.requests[e?.requestId];assert(e?.id===id&&uuid.test(id)&&validEvent(e)&&r&&sameRoute(r.local,e.from)&&sameRoute(r.remote,e.to)&&e.seq<=owner.seq,'Invalid pending private event binding.');
    }
    for(const [key,value] of Object.entries(owner.seen))assert(typeof key==='string'&&key.length<=1024&&typeof value==='string'&&value.length<=128,'Invalid private replay record.');
    for(const [key,row] of next.cleanup??[])assert(typeof key==='string'&&row?.owner===personaId&&bySign.has(row.key)&&typeof row.server==='string'&&/^[a-f0-9]{96}$/.test(row.id)&&Number.isSafeInteger(row.expires),'Invalid private custody cleanup record.');
    if(validateOnly)return next;
    // A backup is restored as one complete owned snapshot. The caller prevents
    // replacing an active Persona; do not merge unrelated signing identities.
    await this._transaction(()=>{
      for(const [id,row]of Object.entries(this.state.endpoints))if(row.owner===personaId)delete this.state.endpoints[id];
      for(const [key,row]of Object.entries(this.state.cleanup))if(row.owner===personaId)delete this.state.cleanup[key];
      for(const row of next.endpoints)this.state.endpoints[row.id]=row;
      this.state.owners[personaId]=owner;
      for(const [key,row]of next.cleanup??[])this.state.cleanup[key]=row;
    });
    this._dropRuntimePersona(personaId);
    for(const row of next.endpoints)await this._loadEndpoint(row);
    for(const row of this.transport.status().filter(connected))this._scheduleRecovery(row.id,300);this._scheduleFlush(0);
  }
  _dropRuntimePersona(personaId){
    for(const [id,endpoint]of this.keys)if(endpoint.owner===personaId){this.keys.delete(id);const path=mailbox(endpoint.sign);if(this.mail.get(path)===endpoint){this.mail.delete(path);this.leases.get(path)?.();this.leases.delete(path);}}
  }
  async forgetPersona(personaId){
    await this._transaction(()=>{delete this.state.owners[personaId];for(const [id,row]of Object.entries(this.state.endpoints))if(row.owner===personaId)delete this.state.endpoints[id];for(const [key,row]of Object.entries(this.state.cleanup))if(row.owner===personaId)delete this.state.cleanup[key];});this._dropRuntimePersona(personaId);
  }
  _scheduleFlush(delay){if(this.closed)return;if(this.flushDue&&this.flushDue<=this.now()+delay)return;clearTimeout(this.retryTimer);this.flushDue=this.now()+delay;this.retryTimer=setTimeout(()=>{this.flushDue=0;this._track(this._flush().catch(e=>this._diagnostic(e,'outbox')));},Math.max(0,delay));this.retryTimer.unref?.();}
  async _flush(){
    if(this.closed)return;
    if(!this.usable()){this._scheduleFlush(1000);return;}
    let next=Infinity;
    const jobs=[];
    for(const [personaId,owner]of Object.entries(this.state.owners)){
      const streams=new Set();
      for(const row of Object.values(owner.outbox).sort((a,b)=>a.event.seq-b.event.seq)){
        const e=row.event,id=e.id;
        if(row.custodyUntil>0&&e.kind==='intro')continue;
        // A cancellation can overtake its INTRO. Other events wait for a
        // receipt or custody of the preceding operation on the same admission.
        const stream=e.requestId+(e.kind==='cancel'?'/cancel':'');
        if(streams.has(stream))continue;
        if(!(row.custodyUntil>this.now()))streams.add(stream);
        const previous=e.kind==='intro'&&owner.requests[e.requestId]?.previous;
        if(previous&&Object.values(owner.outbox).some(o=>o.event.kind==='remove'&&owner.requests[o.event.requestId]?.conversationId===previous))continue;
        if(this.flushing.has(id))continue;
        const expires=transient(e.kind)?e.at+EXPIRY:Infinity;
        if(expires<=this.now()){
          jobs.push(this._transaction(()=>{
            if(owner.outbox[id]){this._progress(owner,e,'expired');delete owner.outbox[id];}
          }).then(()=>this._scheduleFlush(0)));
          continue;
        }
        const due=Math.max(row.nextAt??0,row.custodyUntil??0);
        if(due>this.now()){next=Math.min(next,due,expires);continue;}
        if(this.flushing.size>=16||!this.transport.status().some(s=>s.id===e.to.server&&connected(s))){
          next=Math.min(next,this.now()+(this.flushing.size>=16?250:this.retryMs),expires);continue;
        }
        this.flushing.add(id);
        jobs.push(this._deliver(personaId,id).catch(error=>this._diagnostic(error,'delivery')).finally(()=>{
          this.flushing.delete(id);
          const pending=owner.outbox[id];
          if(!pending||pending.custodyUntil>this.now())this._scheduleFlush(0);
          else this._scheduleFlush(Math.max(250,Math.min(expires,pending.nextAt??0)-this.now()));
        }));
      }
    }
    if(next!==Infinity)this._scheduleFlush(Math.max(250,next-this.now()));
    await Promise.all(jobs);
  }
  async _publish(event,sealed){
    assert(!this.closed&&this.usable(),'Private publication unavailable.');
    await this.transport.publish(sealed.topic,sealed.payload,{server:event.to.server,qos:0,retain:false,signal:this.abort.signal});
  }
  async _probe(personaId,endpoint,event){
    const probe={...event,id:randomUUID(),kind:'probe',at:this.now(),data:{}};
    const sealed=await seal(endpoint,probe);
    if(this.closed)return false;
    let timer;
    const received=new Promise(resolve=>{
      this.probes.set(probe.id,{personaId,event,resolve});
      timer=setTimeout(()=>resolve(false),4500);
    });
    try{await this._publish(probe,sealed);return await received;}
    finally{clearTimeout(timer);this.probes.delete(probe.id);}
  }
  async _deposit(endpoint,event,sealed){
    const receipt=await this._timeCall(event.to.server,'put',endpoint,{to:event.to.sign,id:custodyId(event),sealed:sealed.payload});
    assert(Number.isSafeInteger(receipt.expires)&&receipt.expires>this.now(),'Invalid relay custody receipt.');
    return receipt.expires;
  }
  async _deliver(personaId,id){
    const owner=this._owner(personaId),row=owner.outbox[id];
    if(!row||(row.event.kind==='intro'&&row.custodyUntil>0))return;
    const event=clone(row.event),endpoint=this.mail.get(mailbox(event.from.sign));
    assert(endpoint?.owner===personaId&&endpoint.box===event.from.box,'Private sender is unavailable.');
    const active=()=>!this.closed&&this.usable()&&this.state.owners[personaId]===owner&&owner.outbox[id]===row;
    await this._transaction(()=>{
      if(!active())return;
      row.nextAt=this.now()+this.retryMs;row.attempts++;row.delivery='submitting';
    });
    if(!active())return;
    await this.transport.waitForSubscription(mailbox(endpoint.sign),{server:event.to.server,timeoutMs:10000,signal:this.abort.signal});
    if(!active())return;
    if(transient(event.kind)&&!await this._probe(personaId,endpoint,event))return;
    const sealed=await seal(endpoint,event);
    if(!active())return;
    if(event.kind==='intro'){
      // A confirmed PUT is the only SENT transition. The live copy reuses
      // this signed event ID and is never retried or required for success.
      try{
        const expires=await this._deposit(endpoint,event,sealed);
        await this._delivery(personaId,id,'in-custody',expires);
      }catch(error){await this._delivery(personaId,id,'retrying');this._diagnostic(error,'custody');return;}
      if(active()&&!owner.requests[event.requestId]?.cancelRequested)
        await this._publish(event,sealed).catch(()=>{});
      return;
    }
    if(transient(event.kind)&&this.now()-event.at>=EXPIRY)return;
    let sent=false;
    try{await this._publish(event,sealed);sent=true;}catch{}
    if(!active())return;
    await this._delivery(personaId,id,sent?'submitted':'retrying');
    if(transient(event.kind))return;
    if(sent&&active())await new Promise(resolve=>{
      const finish=()=>{clearTimeout(timer);this.receiptWaits.delete(id);resolve();};
      const timer=setTimeout(finish,850);this.receiptWaits.set(id,finish);
    });
    if(!active()||row.custodyUntil>this.now())return;
    try{
      const expires=await this._deposit(endpoint,event,sealed);
      await this._delivery(personaId,id,'in-custody',expires);
    }catch(error){this._diagnostic(error,'custody');}
  }
  _progress(owner,e,delivery){
    const r=owner.requests[e.requestId];if(!r)return;
    if(['intro','accept','decline','cancel','canceled'].includes(e.kind)&&
       !(e.kind==='intro'&&(r.cancelRequested||r.status!=='pending')))r.delivery=delivery;
    const c=owner.conversations[r.conversationId];
    if(!c||c.requestId!==r.id)return;
    if(e.kind==='message'){
      const m=c.messages.find(m=>m.id===e.id);
      if(m)m.delivery=delivery;
    }
    if(e.kind==='hud'&&c.ownHudSeq===e.seq)c.hudDelivery=delivery;
    if(e.kind==='remove')c.removal=delivery;
    if(e.kind==='disclose'&&c.lastDisclosureId===e.id){
      c.presentationDelivery=delivery;
      if(delivery==='unavailable'&&e.data.request){delete c.ownPresentation;c.revealReceived=e.data.request;}
    }
    if(e.kind==='reveal-request'&&delivery==='unavailable'&&c.revealSent===e.id)delete c.revealSent;
    if(signals.includes(e.kind)&&delivery==='delivered')recordSignal(c,e,true,this.now());
  }
  async _delivery(personaId,id,delivery,expires){
    if(this.closed)return;
    await this._transaction(()=>{
      if(this.closed)return;
      const owner=this.state.owners[personaId],pending=owner?.outbox[id];
      if(!pending)return;
      pending.delivery=delivery;if(expires)pending.custodyUntil=expires;
      this._progress(owner,pending.event,delivery);
    });
  }
  async _receivePacket(message){
    if(!this._messageCurrent(message)||message.retain||!message.payload?.length||message.payload.length>2*1024*1024)return;
    if(message.topic==='/oz/time/v1/reply'){
      let reply;try{reply=JSON.parse(Buffer.from(message.payload).toString('utf8'));}catch{return;}
      if(!object(reply))return;
      const call=this.calls.get(reply.nonce);
      if(call?.server===message.server&&call.generation===message.generation&&call.connection===message.connection){
        reply.ok===true?call.resolve(reply):call.reject(Error(reply.error??'Relay rejected operation.'));
      }else if(!reply.nonce&&reply.kind==='oz.time.policy'&&Number.isSafeInteger(reply.interval)&&reply.interval>0){
        // A missed or foreign request nonce never changes recovery policy.
        const policy=this._acceptPolicy(message.server,reply);
        if(!this.recovering.has(message.server))this._scheduleRecovery(message.server,policy.intervalMs);
      }
      return;
    }
    const endpoint=this.mail.get(message.topic);if(!endpoint)return;
    const event=await open(endpoint,message);
    const current=()=>this._messageCurrent(message)&&this.mail.get(message.topic)===endpoint;
    if(event&&current())await this._consume(endpoint.owner,event,false,current);
  }
  async _receipt(personaId,owner,event,recovered,current){
    const id=event.data?.eventId,result=event.data?.result;
    if(!uuid.test(id)||!['received','unavailable'].includes(result))return false;
    const matches=e=>e.requestId===event.requestId&&sameRoute(e.from,event.to)&&sameRoute(e.to,event.from);
    const probe=this.probes.get(id);
    if(probe){
      if(recovered||probe.personaId!==personaId||!matches(probe.event))return false;
      probe.resolve(result==='received');return true;
    }
    // A duplicate durable receipt can be cleaned up, but must not produce
    // a new delivery transition or an event for an unmatched sender.
    if(!owner.outbox[id])return true;
    const changed=await this._transaction(()=>{
      const row=owner.outbox[id];
      if(!current()||!row||!matches(row.event))return false;
      const r=owner.requests[event.requestId];
      if(result==='unavailable'&&r?.direction==='sent'&&r.status==='pending'&&['intro','cancel'].includes(row.event.kind)){
        r.status='unavailable';r.delivery='unavailable';
        for(const [key,item] of Object.entries(owner.outbox)){
          if(item.event.requestId===r.id&&['intro','cancel'].includes(item.event.kind))delete owner.outbox[key];
        }
      }else{
        this._progress(owner,row.event,result==='received'?'delivered':'unavailable');
        delete owner.outbox[id];
      }
      return true;
    });
    if(changed){
      this.receiptWaits.get(id)?.();
      this.emit('event',{type:'private.receipt',personaId,requestId:event.requestId,eventId:id,result});
      this._scheduleFlush(0);
    }
    return changed||!owner.outbox[id];
  }
  _applyChat(owner,r,c,event,recovered,proof){
    const {kind,data,seq}=event;
    if(kind==='remove'){
      endContact(owner,r,c);
      return true;
    }
    if(transient(kind)&&(seq<=(r.remoteSeq??0)||this.now()-event.at>=EXPIRY))return false;
    if(kind==='message'){
      let message;try{message=normalizeMessage(data);}catch{return false;}
      const parent=message.ice?.kind==='answer'?message.ice.question:message.reply?.kind==='message'?message.reply.id:undefined;
      if(parent&&recovered&&!c.messages.some(m=>m.id===parent))return;
      if(!validAnswer(c,message,false))return false;
      if(message.reply?.side)message.reply.side=message.reply.side==='mine'?'peer':'mine';
      if(message.reply&&!replyMatches(c,message.reply)){delete message.reply;message.replyUnavailable=true;}
      const at=Math.min(event.at,this.now());
      c.messages.push({...message,id:event.id,mine:false,at,delivery:'received'});
      c.lastMessageAt=Math.max(c.lastMessageAt??0,at);
    }else if(kind==='confirm'){
      const m=c.messages.find(m=>m.mine&&m.id===data?.message);
      if(!m)return recovered?undefined:false;
      m.acknowledged=true;
    }else if(kind==='contexts'){
      if(!validContexts(data))return false;
      if(seq>(c.peerContextsSeq??0)){c.peerContexts=clone(data);c.peerContextsSeq=seq;}
    }else if(kind==='hud'){
      let hud;try{hud=normalizeHud(data);}catch{return false;}
      if(seq>(c.peerHudSeq??0)){c.peerHud=hud;c.peerHudSeq=seq;}
    }else if(kind==='reveal-request'){
      if(!only(data,[])||c.ownCard.presentation!=='anonymous'||c.ownPresentation||c.revealReceived)return false;
      c.revealReceived=event.id;
    }else if(kind==='disclose'){
      if(!safeText(data?.name)||!only(data,['name','request','proof']))return false;
      if(data.request!==undefined||data.proof!==undefined){
        if(!proof||!uuid.test(data.request)||data.request!==c.revealSent||c.peerCard.presentation!=='anonymous'||c.peerPresentation)return false;
        if((r.peerKey.startsWith('persona:')&&r.peerKey!==proof)||
          Object.values(owner.conversations).some(other=>other!==c&&other.active&&other.peerKey===proof))return false;
        r.peerKey=c.peerKey=proof;r.peerName=data.name;delete c.revealSent;
      }
      c.peerPresentation={name:data.name};c.peerName=data.name;
    }else if(signals.includes(kind)){
      if(kind==='pong'){
        if(!only(data,['pingId'])||!uuid.test(data.pingId))return false;
        // A valid PONG may race the PING receipt.
        const original=owner.outbox[data.pingId]?.event;
        if(original?.kind==='ping'&&original.requestId===r.id)recordSignal(c,original,true,this.now());
        if(!pendingPing(c,true,this.now()).has(data.pingId))return false;
      }else if(!only(data,[]))return false;
      recordSignal(c,event,false,this.now());
    }else return false;
    return true;
  }
  async _consume(personaId,event,recovered,current=()=>!this.closed){
    if(!current()||!this.usable()||!validEvent(event)||!uuid.test(event.id)||!uuid.test(event.requestId)||event.at>this.now()+5000)return false;
    const path=mailbox(event.to.sign),endpoint=this.mail.get(path);
    if(endpoint?.owner!==personaId||endpoint.box!==event.to.box)return false;
    const owner=this._owner(personaId),request=owner.requests[event.requestId];
    const active=()=>current()&&this.usable()&&this.state.owners[personaId]===owner&&this.mail.get(path)===endpoint;
    if(event.kind==='ack')return this._receipt(personaId,owner,event,recovered,active);
    if(event.kind==='probe'){
      const c=request&&owner.conversations[request.conversationId];
      if(!request||!c?.active||c.requestId!==request.id||!sameRoute(request.local,event.to)||!sameRoute(request.remote,event.from))return false;
      if(!recovered)await this._ack(personaId,event,!event.data?.operation,false);
      return true;
    }
    const seenKey=[event.from.sign,event.to.sign,event.requestId,event.id].join('/');
    const fingerprint=digest(encode([event.kind,event.seq,event.at,event.data]));
    let accepted,notice,peerProof;
    if((event.kind==='intro'&&!request&&event.data?.card?.presentation==='persona')||
      (event.kind==='disclose'&&event.data?.proof))peerProof=await verifyPresentation(event.from,event.data.proof);
    if(!active())return false;
    await this._transaction(()=>{
      if(!active())return;
      if(owner.seen[seenKey]!==undefined){accepted=owner.seen[seenKey]===fingerprint;return;}
      let r=owner.requests[event.requestId];
      if(r&&(!sameRoute(r.local,event.to)||!sameRoute(r.remote,event.from)))return;
      const apply=()=>{
        if(!r&&['intro','cancel'].includes(event.kind)){
          const origin=event.data?.origin;
          if(endpoint.role!=='scope'||endpoint.binding!==origin?.token||Object.keys(owner.requests).length>=4096)return;
          const admission=this.admitOrigin(personaId,event.to,origin);
          if(admission!==true)return admission;
        }
        if(event.kind==='intro'&&!r){
          let card;try{card=normalizeCard(event.data.card);}catch{return false;}
          const {key,token,revision}=event.data.origin;
          const old=uuid.test(event.data.previous)&&owner.conversations[event.data.previous];
          const previous=old&&!old.active&&sameRoute(owner.requests[old.requestId]?.remote,event.from)?old:undefined;
          const peerKey=previous?.peerKey??peerProof??'private:'+event.from.sign;
          const line=introText(event.data.text);
          r={id:event.requestId,peerKey,peerName:card.name??'Anonymous',direction:'received',status:'pending',
            delivery:'received',card,...(line?{text:line}:{}),...(previous?{previous:previous.id}:{}),
            offerId:event.id,origin:{key,token,revision},at:Math.min(event.at,this.now()),local:clone(event.to),remote:clone(event.from)};
          const hasContact=Object.values(owner.conversations).some(c=>c.active&&c.peerKey===peerKey);
          const pending=Object.values(owner.requests).filter(other=>other.peerKey===peerKey&&other.status==='pending');
          const duplicate=pending.some(p=>p.direction==='received'),crossed=pending.find(p=>p.direction==='sent');
          if(hasContact||duplicate||(crossed&&crossed.id<r.id)){
            this._event(owner,r,'decline',{});r.status='declined';r.delivery='queued';
            if(!hasContact&&!duplicate&&crossed&&!crossed.cancelRequested)crossed.crossedId=r.id;
          }else{
            if(crossed&&!crossed.cancelRequested){
              this._event(owner,crossed,'cancel',{origin:crossed.origin});
              r.crossedId=crossed.id;crossed.cancelRequested=true;crossed.delivery='cancellation-queued';
            }
            notice='introduction.received';
          }
          owner.requests[r.id]=r;return true;
        }
        if(event.kind==='cancel'||(event.kind==='intro'&&r?.status==='canceled')){
          if(!r)r={id:event.requestId,peerKey:'private:'+event.from.sign,peerName:'Anonymous',direction:'received',
            status:'canceled',delivery:'queued',at:Math.min(event.at,this.now()),local:clone(event.to),remote:clone(event.from)};
          if(r.direction!=='received')return false;
          if(r.status==='pending'||r.status==='canceled'){
            if(!Object.values(owner.outbox).some(o=>o.event.requestId===r.id&&o.event.kind==='canceled'))this._event(owner,r,'canceled',{});
            r.status='canceled';r.delivery='queued';owner.requests[r.id]=r;
          }
          return true;
        }
        if(!r)return;
        if(event.kind==='intro')return r.direction==='received'&&r.offerId===event.id;
        if(['accept','decline','canceled'].includes(event.kind)){
          if(r.direction!=='sent'||r.status!=='pending')return false;
          if(event.kind==='accept'){
            if(event.data?.conversationId!==(r.previous??r.id))return false;
            try{this._admit(owner,r,normalizeCard(event.data.card),Math.min(event.at,this.now()));}catch{return false;}
            notice='introduction.accepted';
          }else{
            r.status=event.kind==='decline'?'declined':'canceled';notice='introduction.'+r.status;
          }
          r.delivery='confirmed';
          for(const [id,pending]of Object.entries(owner.outbox))
            if(pending.event.requestId===r.id&&['intro','cancel'].includes(pending.event.kind))delete owner.outbox[id];
          return true;
        }
        // A live line can overtake an acceptance being recovered from custody.
        // Withhold a receipt so the sender can deposit this line for recovery.
        if(r.status==='pending')return;
        const c=owner.conversations[r.conversationId];
        if(!c?.active||c.requestId!==r.id||r.status!=='accepted')return false;
        const result=this._applyChat(owner,r,c,event,recovered,peerProof);
        if(result)notice=event.kind==='message'?'message.received':'private.action.received';
        return result;
      };
      accepted=apply();
      if(accepted!==undefined){
        owner.seen[seenKey]=accepted?fingerprint:'rejected';
        if(accepted&&r)r.remoteSeq=Math.max(r.remoteSeq??0,event.seq);
      }
    });
    if(accepted===undefined||!active())return false;
    if(notice)this.emit('event',{type:notice,kind:event.kind,personaId,requestId:event.requestId,conversationId:owner.requests[event.requestId]?.conversationId,eventId:event.id});
    this._scheduleFlush(0);
    await this._ack(personaId,event,accepted,recovered);
    return active();
  }
  async _ack(personaId,event,accepted,recovered){
    if(this.closed||!this.usable())return;
    const endpoint=this.mail.get(mailbox(event.to.sign));if(endpoint?.owner!==personaId)return;
    const ack={id:randomUUID(),kind:'ack',requestId:event.requestId,seq:0,at:recovered?event.at:this.now(),from:event.to,to:event.from,data:{eventId:event.id,result:accepted?'received':'unavailable'}};
    const sealed=await seal(endpoint,ack);
    if(this.closed||!this.usable()||this.mail.get(mailbox(event.to.sign))!==endpoint)return;
    if(recovered)await this._deposit(endpoint,ack,sealed);
    else await this._publish(ack,sealed).catch(()=>{});
  }
  async _timeCall(server,op,endpoint,options={}){
    const nonce=randomUUID(),at=this.now(),key=endpoint?.sign??'',{to='',id='',sealed='',cursor=''}=options;
    const sig=endpoint?await sign(endpoint.signer,encode(['oz-time-1',op,nonce,at,key,to,id,digest(Buffer.from(sealed)),cursor])):'';
    return this._call(server,{op,nonce,at,key,to,id,sealed,cursor,sig,...(op==='policy'?{clientProtocol:'OZ-052'}:{})});
  }
  async _call(server,payload){
    assert(!this.closed,'Private client is stopped.');assert(this.usable(),'Protocol time unavailable.');
    await this.transport.waitForSubscription('/oz/time/v1/reply',{server,timeoutMs:10000,signal:this.abort.signal});
    assert(!this.closed,'Private client is stopped.');assert(this.usable(),'Protocol time unavailable.');assert(this.calls.size<48,'Private relay is busy.');
    const row=this.transport.status().find(row=>row.id===server);assert(row&&connected(row),'Private relay connection changed.');
    let timer;const reply=new Promise((resolve,reject)=>{this.calls.set(payload.nonce,{server,generation:row.generation,connection:row.lastConnection,resolve,reject});timer=setTimeout(()=>reject(Error('Relay response deadline.')),10000);});
    // Attach immediately: a publish failure must not leave an unhandled timeout.
    reply.catch(()=>{});
    try{await this.transport.publish('/oz/time/v1/request',JSON.stringify(payload),{server,qos:0,retain:false,signal:this.abort.signal});return await reply;}finally{clearTimeout(timer);this.calls.delete(payload.nonce);}
  }
  _acceptPolicy(server,response){
    const caps=Array.isArray(response.capabilities)?response.capabilities:[];
    const bounded=(value,fallback,max)=>Number.isSafeInteger(value)&&value>0?Math.min(value,max):fallback;
    const p={capabilities:caps,intervalMs:bounded(response.interval,300,86400)*1000,personas:bounded(response.consolidatePersonas,32,128),endpoints:bounded(response.consolidateEndpoints,256,1024),dropBatchEndpoints:bounded(response.dropBatchEndpoints,32,256),dropBatchIDs:bounded(response.dropBatchIDs,128,1024)};
    this.policy.set(server,p);this.emit('event',{type:'network.policy',server,policy:clone(p)});return p;
  }
  _statusChanged(){
    if(this.closed)return;
    for(const row of this.transport.status()){
      for(const call of this.calls.values())if(call.server===row.id&&(!connected(row)||call.generation!==row.generation||call.connection!==row.lastConnection))
        call.reject(Error('Private relay connection changed.'));
      const generation=String(row.generation??'')+':'+String(row.lastConnection??row.connection??'');
      if(!connected(row)){this.generations.delete(row.id);this.policy.delete(row.id);clearTimeout(this.recoveryTimers.get(row.id));this.recoveryTimers.delete(row.id);continue;}
      if(this.generations.get(row.id)!==generation){this.generations.set(row.id,generation);this.policy.delete(row.id);this._scheduleRecovery(row.id,100);this._scheduleFlush(0);}
    }
  }
  _scheduleRecovery(server,delay){
    if(this.closed)return;clearTimeout(this.recoveryTimers.get(server));const timer=setTimeout(()=>{this.recoveryTimers.delete(server);this._track(this._recoverServer(server).catch(e=>this._diagnostic(e,'recovery')).finally(()=>{if(!this.closed&&this.transport.status().some(s=>s.id===server&&connected(s)))this._scheduleRecovery(server,this.policy.get(server)?.intervalMs??300000);}));},delay);timer.unref?.();this.recoveryTimers.set(server,timer);
  }
  async recover(server){const servers=this.transport.status().filter(s=>connected(s)&&(!server||server===s.id));const outcomes=await Promise.allSettled(servers.map(s=>this._recoverServer(s.id)));const error=outcomes.find(r=>r.status==='rejected');if(error)throw error.reason;return {servers:servers.map(s=>s.id),recovered:true};}
  async _recoverServer(server){
    if(this.closed)return;if(this.recovering.has(server))return this.recovering.get(server);
    const work=(async()=>{
      const generation=this.generations.get(server),active=()=>!this.closed&&this.usable()&&this.generations.get(server)===generation;
      let policy=this.policy.get(server);if(!policy){const reply=await this._timeCall(server,'policy');assert(active(),'Recovery connection changed.');policy=this._acceptPolicy(server,reply);}
      assert(active(),'Recovery connection changed.');
      await this._cleanup(server);
      const endpoints=[...this.mail.values()].filter(e=>this.getPersona(e.owner)).sort((a,b)=>a.sign.localeCompare(b.sign));
      const owners=[...new Set(endpoints.map(e=>e.owner))].sort();if(!owners.length)return;
      assert(policy.capabilities.includes('persona-consolidation-v2'),'Server does not support OZ-052 Persona consolidation.');
      assert(owners.length<=policy.personas&&endpoints.length<=policy.endpoints,'Private recovery exceeds advertised server capacity.');
      const personas=owners.map(id=>({id,endpoints:endpoints.filter(e=>e.owner===id)}));let cursor='';const visited=new Set();
      for(let page=0;page<64;page++){
        assert(active(),'Recovery connection changed.');
        const nonce=randomUUID(),at=this.now(),list=personas.map(p=>[p.id,p.endpoints.map(e=>e.sign)]),hash=digest(encode(list));
        const proofs=await Promise.all(personas.map(async p=>({id:p.id,endpoints:await Promise.all(p.endpoints.map(async e=>({key:e.sign,sig:await sign(e.signer,encode(['oz-time-2','consolidate',nonce,at,p.id,e.sign,hash,cursor]))})))})));
        const response=await this._call(server,{v:'oz-time-2',op:'consolidate',nonce,at,personas:proofs,cursor});
        assert(active(),'Recovery connection changed.');assert(response.v==='oz-time-2'&&response.op==='consolidate'&&Array.isArray(response.rows)&&response.rows.length<=256,'Invalid consolidated reply.');
        for(const item of response.rows){
          const endpoint=endpoints.find(e=>e.sign===item?.key&&e.owner===item?.persona),record=item?.record;
          if(!endpoint||!Number.isSafeInteger(record?.expires)||record.expires<=this.now()||typeof record.sealed!=='string'||!/^[a-f0-9]{96}$/.test(record.id))continue;
          const cleanupKey=JSON.stringify([server,endpoint.sign,record.id]);if(this.state.cleanup[cleanupKey])continue;
          const event=await open(endpoint,{server,topic:mailbox(endpoint.sign),payload:record.sealed},record);if(!event)continue;assert(active(),'Recovery connection changed.');
          if(await this._consume(endpoint.owner,event,true,active)){await this._transaction(()=>{this.state.cleanup[cleanupKey]={server,owner:endpoint.owner,key:endpoint.sign,id:record.id,expires:record.expires};});}
        }
        await this._cleanup(server);
        if(response.complete===true&&!response.next){this.emit('event',{type:'private.recovered',server,pages:page+1});return;}
        const next=response.next;assert(typeof next==='string'&&next.length>0&&next.length<=4096&&!visited.has(next),'Invalid recovery continuation.');visited.add(next);cursor=next;
      }
      throw Error('Private recovery page limit reached; pending custody is preserved.');
    })();this.recovering.set(server,work);try{return await work;}finally{this.recovering.delete(server);}
  }
  async _cleanup(server){
    const policy=this.policy.get(server);if(!policy?.capabilities.includes('cleanup-batch'))return;
    const entries=Object.entries(this.state.cleanup).filter(([,r])=>r.server===server);
    const groups=[];let selected=0;
    for(const [key,row]of entries){
      if(selected>=(policy.dropBatchIDs??128))break;
      const endpoint=this.mail.get(mailbox(row.key));if(!endpoint||endpoint.owner!==row.owner)continue;
      let group=groups.find(g=>g.endpoint.sign===endpoint.sign);
      if(!group){if(groups.length>=(policy.dropBatchEndpoints??32))continue;group={endpoint,ids:[],keys:[]};groups.push(group);}
      group.ids.push(row.id);group.keys.push(key);selected++;
    }
    if(!groups.length)return;
    const nonce=randomUUID(),at=this.now(),hash=digest(encode(groups.map(g=>[g.endpoint.sign,g.ids])));
    const items=await Promise.all(groups.map(async g=>({key:g.endpoint.sign,ids:g.ids,sig:await sign(g.endpoint.signer,encode(['oz-time-2','drop-batch',nonce,at,g.endpoint.sign,hash]))})));
    const response=await this._call(server,{v:'oz-time-2',op:'drop-batch',nonce,at,items});assert(response.v==='oz-time-2'&&response.op==='drop-batch','Invalid custody cleanup response.');
    assert(Array.isArray(response.results)&&response.results.length<=selected,'Invalid custody cleanup outcomes.');
    const expected=new Map(groups.flatMap(g=>g.ids.map((id,i)=>[JSON.stringify([g.endpoint.sign,id]),g.keys[i]]))),settled=new Set();
    for(const result of response.results){
      const tuple=JSON.stringify([result?.key,result?.id]);assert(expected.has(tuple)&&!settled.has(tuple)&&['removed','absent'].includes(result.status),'Invalid custody cleanup outcome.');settled.add(tuple);
    }
    await this._transaction(()=>{for(const tuple of settled)delete this.state.cleanup[expected.get(tuple)];});
    assert(settled.size===selected,'Incomplete cleanup response; unresolved custody remains queued.');
  }
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { PrivateClient, normalizeCard, normalizeHud, normalizeMessage } from '../src/private.mjs';
import * as codec from '../src/private-codec.mjs';
import { HumanDirectedOracle } from './fixtures/client082-directed-oracle.mjs';
import { topic, unsignedParticipation, signParticipation } from '../src/vendor/live-codec.mjs';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,timeout=4000){const end=Date.now()+timeout;while(Date.now()<end){const value=fn();if(value)return value;await sleep(10);}throw Error('Condition deadline');}
async function endpoint(owner='test'){const [s,b]=await Promise.all([codec.generateKey(),codec.generateKey('ECDH')]);return {owner,sign:s.publicKey,box:b.publicKey,signer:await codec.importPrivate(s.privateKeyJwk),decryptor:await codec.importPrivate(b.privateKeyJwk,'ECDH')};}
const route=e=>({sign:e.sign,box:e.box,server:'test'});
const event=(a,b,data={text:'Protocol verification'})=>({id:randomUUID(),requestId:randomUUID(),kind:'message',seq:1,at:Date.now(),from:route(a),to:route(b),data});

test('agent envelope decrypts in exact human CLIENT-082 source; human envelope decrypts in agent',async()=>{
 const a=await endpoint('a'),b=await endpoint('b'),e=event(a,b);
 const oracle=new HumanDirectedOracle();oracle.ready=Promise.resolve();oracle.mail=new Map([[codec.mailbox(a.sign),{owner:'a',route:route(a),signer:a.signer,decryptor:a.decryptor}],[codec.mailbox(b.sign),{owner:'b',route:route(b),signer:b.signer,decryptor:b.decryptor}]]);oracle.custodyId052=codec.custodyId;
 let received;oracle.consumer=async(owner,value)=>{received={owner,event:value};return true;};
 const packet=await codec.seal(a,e);assert.equal(await oracle.open({server:'test',topic:packet.topic,payload:Buffer.from(packet.payload),retain:false}),true);assert.deepEqual(received,{owner:'b',event:e});
 const reverse=event(b,a,{text:'Human wire reply'});const human=await oracle.seal('b',reverse);const opened=await codec.open(a,{server:'test',topic:human.to,payload:human.payload});assert.deepEqual(opened,reverse);
});

test('signature, HPKE mailbox binding, ciphertext tampering, and custody binding fail closed',async()=>{
 const a=await endpoint(),b=await endpoint(),c=await endpoint(),e=event(a,b),p=await codec.seal(a,e);
 assert.equal(await codec.open(c,{server:'test',topic:p.topic,payload:p.payload}),undefined);
 const changed=JSON.parse(p.payload);const bytes=Buffer.from(changed[2],'base64');bytes[8]^=1;changed[2]=bytes.toString('base64');
 assert.equal(await codec.open(b,{server:'test',topic:p.topic,payload:JSON.stringify(changed)}),undefined);
 assert.equal(await codec.open(b,{server:'test',topic:p.topic,payload:p.payload,retain:true}),undefined);
 assert.equal(await codec.open(b,{server:'test',topic:p.topic,payload:p.payload},{source:c.sign,id:codec.custodyId(e)}),undefined);
 assert.deepEqual(await codec.open(b,{server:'test',topic:p.topic,payload:p.payload},{source:a.sign,id:codec.custodyId(e)}),e);
});

class Bus {
 constructor(){this.clients=[];this.custody=new Map();this.puts=0;this.drops=0;}
 transport(){
  const t=new EventEmitter();
  t.paths=new Set();t.online=true;t.generation=1;t.connection=1;t.qos=[];
  t.status=()=>[{id:'test',state:t.online?'READY':'STOPPED',generation:t.generation,lastConnection:t.connection,
    subscriptions:[...t.paths].map(topic=>({topic,qos:0,granted:0,status:'acknowledged'}))}];
  t.subscribe=(path,options)=>{t.qos.push(options.qos);t.paths.add(path);return()=>t.paths.delete(path);};
  t.waitForSubscription=async path=>assert.ok(t.paths.has(path));
  t.publish=async(path,payload,options={})=>{
   t.qos.push(options.qos);
   if(!t.online)throw Error('Offline');
   if(path==='/oz/time/v1/request')await this.time(t,JSON.parse(payload));
   else for(const other of this.clients)if(other.online&&other.paths.has(path))
     queueMicrotask(()=>other.emit('message',{server:'test',topic:path,payload:Buffer.from(payload),retain:false,generation:other.generation,connection:other.connection}));
   return {qos:0};
  };
  this.clients.push(t);return t;
 }
 async time(t,p){let result={ok:true,nonce:p.nonce};
  if(p.op==='policy')result={...result,kind:'oz.time.policy',protocol:'OZ-052',interval:300,capabilities:['persona-consolidation-v2','cleanup-batch'],consolidatePersonas:32,consolidateEndpoints:256,dropBatchIDs:128};
  else if(p.op==='put'){
   assert.equal(await codec.verify(p.key,p.sig,codec.encode(['oz-time-1',p.op,p.nonce,p.at,p.key,p.to,p.id,codec.digest(Buffer.from(p.sealed)),p.cursor])),true);
   this.puts++;const expires=Date.now()+604800000;this.custody.set(p.to+'/'+p.id,{id:p.id,source:p.key,to:p.to,sealed:p.sealed,expires});result.expires=expires;
  }else if(p.op==='consolidate'){
   const list=p.personas.map(o=>[o.id,o.endpoints.map(e=>e.key)]),hash=codec.digest(codec.encode(list));const rows=[];
   for(const persona of p.personas)for(const endpoint of persona.endpoints){assert.equal(await codec.verify(endpoint.key,endpoint.sig,codec.encode(['oz-time-2','consolidate',p.nonce,p.at,persona.id,endpoint.key,hash,p.cursor])),true);for(const r of this.custody.values())if(r.to===endpoint.key)rows.push({persona:persona.id,key:endpoint.key,record:r});}
   result={...result,v:'oz-time-2',op:'consolidate',rows,complete:true,next:''};
  }else if(p.op==='drop-batch'){
   const hash=codec.digest(codec.encode(p.items.map(e=>[e.key,e.ids]))),results=[];
   for(const item of p.items){assert.equal(await codec.verify(item.key,item.sig,codec.encode(['oz-time-2','drop-batch',p.nonce,p.at,item.key,hash])),true);for(const id of item.ids){const present=this.custody.delete(item.key+'/'+id);results.push({key:item.key,id,status:present?'removed':'absent'});this.drops++;}}
   result={...result,v:'oz-time-2',op:'drop-batch',results};
  }else throw Error('Unknown operation '+p.op);
  queueMicrotask(()=>t.emit('message',{server:'test',topic:'/oz/time/v1/reply',payload:Buffer.from(JSON.stringify(result)),retain:false,generation:t.generation,connection:t.connection}));
 }
}
async function setup(){
 const bus=new Bus(),ta=bus.transport(),tb=bus.transport();const states=[{},{}];const grants=new Map();let commits=0;
 const options=(i,t)=>({transport:t,state:states[i],save:async()=>{commits++;},getPersona:id=>id===(i?'b':'a')?{id,name:i?'Bob':'Alice'}:undefined,isOriginCurrent:(owner,route,origin)=>{const g=grants.get(owner);return !!g&&g.publicKey===route.sign&&g.intro.box===route.box&&g.key===origin?.key&&g.revision===origin?.revision&&g.token===origin?.token;},retryMs:100});
 const a=new PrivateClient(options(0,ta)),b=new PrivateClient(options(1,tb));await a.start();await b.start();
 const key=await codec.generateKey(),identity={...key,token:codec.digest(codec.unhex(key.publicKey))};
 const ref=await topic('semantic','oz:agent:test','Agent Test');const now=Date.now();const e=unsignedParticipation(ref,{mode:'VIRTUAL',roles:['exploring'],relevants:[],expression:{name:'Bob'}},identity,'sv8wp',1,1,now,now+45000,'upsert');e.intro=await b.addressMaterial({personaId:'b',identity,event:e});const signed=await signParticipation(e,await codec.importPrivate(identity.privateKeyJwk));grants.set('b',signed);
 const target={event:signed,path:'/oz/geohash/sv8wp/'+ref.hash,server:'test'};
 return {bus,a,b,ta,tb,states,grants,target,options,commits:()=>commits};
}

async function recoverIntro(x,id){
 await until(()=>['in-custody','delivered'].includes(x.a.introduction('a',id)?.delivery));
 for(let n=0;n<3&&!x.b.introduction('b',id);n++)await x.b.recover('test');
 return until(()=>x.b.introduction('b',id));
}

test('multi-Persona ownership, INTRO acceptance, message receipts, and restart persistence',async t=>{
 const x=await setup();t.after(async()=>{await x.a.stop();await x.b.stop();});
 const sent=await x.a.sendIntro('a',x.target,{presentation:'persona',name:'Alice'});await recoverIntro(x,sent.id);const received=x.b.introduction('b',sent.id);assert.equal(received.direction,'received');assert.equal(received.status,'pending');assert.equal(x.b.conversations('b').length,0);
 await assert.rejects(x.b.accept('a',sent.id,{presentation:'persona',name:'Alice'}),/Persona/);
 await x.b.accept('b',sent.id,{presentation:'persona',name:'Bob'});await until(()=>x.a.introduction('a',sent.id).status==='accepted');
 const message=await x.a.sendMessage('a',sent.id,{text:'Hello from the Node client'});await until(()=>x.b.messages('b',sent.id).length===1);await until(()=>x.a.messages('a',sent.id)[0].delivery==='delivered');assert.equal(x.b.messages('b',sent.id)[0].text,'Hello from the Node client');
 assert.ok(x.commits()>0);assert.equal(JSON.stringify(x.a.introductions('a')).includes('signerJwk'),false);
 await x.b.stop();const saved=JSON.parse(JSON.stringify(x.states[1]));const b2=new PrivateClient({...x.options(1,x.tb),state:saved});await b2.start();t.after(()=>b2.stop());assert.equal(b2.messages('b',sent.id)[0].id,message.id);
 const reply=await b2.sendMessage('b',sent.id,'Restarted successfully');await until(()=>x.a.messages('a',sent.id).some(m=>m.id===reply.id));
});

test('decline creates no conversation and repeated mismatched-origin introduction is not admitted',async t=>{
 const x=await setup();t.after(async()=>{await x.a.stop();await x.b.stop();});
 const sent=await x.a.sendIntro('a',x.target,{presentation:'anonymous'});await recoverIntro(x,sent.id);
 await x.b.decline('b',sent.id);await until(()=>x.a.introduction('a',sent.id).status==='declined');assert.equal(x.a.conversations('a').length,0);assert.equal(x.b.conversations('b').length,0);
 await assert.rejects(x.a.sendMessage('a',sent.id,'No admission'),/accepted/);
 const altered=structuredClone(x.target);altered.event.revision++;await assert.rejects(x.a.sendIntro('a',altered,{presentation:'anonymous'}),/authentic/);
});

test('offline INTRO custody, consolidated recovery, durable receipt, and acknowledged cleanup',async t=>{
 const x=await setup();t.after(async()=>{await x.a.stop();await x.b.stop();});
 x.tb.online=false;x.tb.emit('status');const request=await x.a.sendIntro('a',x.target,{presentation:'persona',name:'Alice'});await until(()=>x.bus.puts>0);assert.equal(x.a.introduction('a',request.id).status,'pending');await until(()=>x.a.introduction('a',request.id).delivery==='in-custody');assert.equal(x.b.introductions('b').length,0);
 x.tb.online=true;x.tb.emit('status');await x.b.recover('test');assert.equal(x.b.introduction('b',request.id).status,'pending');assert.ok(x.bus.drops>0);assert.equal(Object.keys(x.states[1].cleanup).length,0);
 await x.a.recover('test');assert.equal(x.a.introduction('a',request.id).delivery,'delivered');assert.equal(x.a.introduction('a',request.id).status,'pending');
 await x.b.accept('b',request.id,{presentation:'persona',name:'Bob'});await until(()=>x.a.introduction('a',request.id).status==='accepted');
});

test('card and message validators reject overbroad disclosure and malformed payloads',()=>{
 assert.deepEqual(normalizeCard({presentation:'anonymous'}),{presentation:'anonymous',moods:[],intentions:[],emojis:[]});
 assert.throws(()=>normalizeCard({presentation:'anonymous',name:'Leaked name'}));assert.throws(()=>normalizeCard({presentation:'persona',name:'Alice',secret:'no'}));assert.throws(()=>normalizeMessage({text:'',url:'javascript:alert(1)'}));assert.throws(()=>normalizeMessage({text:'a'.repeat(16385)}));
});

test('Persona backup preserves only owned cryptographic state and rejects altered key/owner',async t=>{
 const x=await setup();t.after(async()=>{await x.a.stop();await x.b.stop();});
 const sent=await x.a.sendIntro('a',x.target,{presentation:'persona',name:'Alice'});await recoverIntro(x,sent.id);
 const backup=x.a.exportPersona('a');assert.equal(backup.personaId,'a');assert.ok(backup.endpoints.every(e=>e.owner==='a'));assert.equal(backup.owner.requests[sent.id].id,sent.id);
 await x.a.stop();const restored=new PrivateClient({...x.options(0,x.ta),state:{}});await restored.start();t.after(()=>restored.stop());
 await restored.importPersona('a',backup);assert.deepEqual(restored.introduction('a',sent.id),x.a.introduction('a',sent.id));
 const wrong=structuredClone(backup);wrong.endpoints[0].owner='b';await assert.rejects(restored.importPersona('a',wrong),/ownership/);
 const corrupt=structuredClone(backup);const another=await codec.generateKey();corrupt.endpoints[0].signerJwk=another.privateKeyJwk;await assert.rejects(restored.importPersona('a',corrupt),/key pair/);
 await restored.forgetPersona('a');assert.equal(Object.keys(restored.state.endpoints).length,0);assert.equal(Object.keys(restored.state.owners).length,0);
});

test('partial cleanup receipt leaves unresolved IDs in durable cleanup queue',async t=>{
 const x=await setup();t.after(async()=>{await x.a.stop();await x.b.stop();});
 const endpoint=[...x.b.mail.values()][0],first='1'.repeat(96),second='2'.repeat(96);
 x.b.policy.set('test',{capabilities:['cleanup-batch'],dropBatchIDs:128,dropBatchEndpoints:32});
 const key1=JSON.stringify(['test',endpoint.sign,first]),key2=JSON.stringify(['test',endpoint.sign,second]);
 x.b.state.cleanup[key1]={server:'test',owner:'b',key:endpoint.sign,id:first,expires:Date.now()+100000};x.b.state.cleanup[key2]={server:'test',owner:'b',key:endpoint.sign,id:second,expires:Date.now()+100000};
 const original=x.b._call;x.b._call=async()=>({v:'oz-time-2',op:'drop-batch',results:[{key:endpoint.sign,id:first,status:'removed'}]});
 await assert.rejects(x.b._cleanup('test'),/Incomplete/);assert.equal(x.b.state.cleanup[key1],undefined);assert.ok(x.b.state.cleanup[key2]);x.b._call=original;
});

test('private input rejects stale connections, lost mailbox grants, and wrong encryption ownership',async t=>{
 const x=await setup();t.after(async()=>{await x.a.stop();await x.b.stop();});
 const sender=await x.a.endpoint('a','pair',randomUUID()),recipient=[...x.b.mail.values()][0];
 const e={...event(sender,recipient),kind:'intro',data:{card:{presentation:'anonymous'},origin:{key:x.target.event.key,token:x.target.event.token,revision:x.target.event.revision}}};
 const packet=await codec.seal(sender,e),incoming=()=>({server:'test',topic:packet.topic,payload:Buffer.from(packet.payload),retain:false,generation:x.tb.generation,connection:x.tb.connection});
 x.tb.emit('message',{...incoming(),generation:0});await sleep(20);assert.equal(x.b.introductions('b').length,0);
 x.tb.emit('message',incoming());x.tb.generation++;x.tb.connection++;await sleep(20);assert.equal(x.b.introductions('b').length,0);
 x.tb.paths.delete(packet.topic);x.tb.emit('message',incoming());await sleep(20);assert.equal(x.b.introductions('b').length,0);
 x.tb.paths.add(packet.topic);const foreign=await endpoint('foreign');assert.equal(await x.b._consume('b',{...e,to:{...e.to,box:foreign.box}},false),false);
 x.tb.emit('message',incoming());await until(()=>x.b.introductions('b').length===1);assert.equal(x.b.introduction('b',e.requestId).status,'pending');
});

test('shutdown fences in-flight decryption and drains pending broker publish before store closure',async t=>{
 const x=await setup();t.after(async()=>{await x.a.stop();await x.b.stop();});
 const sender=await x.a.endpoint('a','pair',randomUUID()),recipient=[...x.b.mail.values()][0];
 const e={...event(sender,recipient),kind:'intro',data:{card:{presentation:'anonymous'},origin:{key:x.target.event.key,token:x.target.event.token,revision:x.target.event.revision}}};
 const packet=await codec.seal(sender,e);
 x.tb.emit('message',{server:'test',topic:packet.topic,payload:Buffer.from(packet.payload),retain:false,generation:x.tb.generation,connection:x.tb.connection});
 await x.b.stop();assert.equal(x.b.introductions('b').length,0);assert.equal(x.b.tasks.size,0);
 let finishPublish;const original=x.ta.publish;x.ta.publish=async(path,payload)=>path==='/oz/time/v1/request'&&JSON.parse(payload).op==='put'?new Promise(resolve=>{finishPublish=()=>resolve({qos:1});}):original(path,payload);
 await x.a.sendIntro('a',x.target,{presentation:'anonymous'});await until(()=>finishPublish);
 let stopped=false;const stopping=x.a.stop().then(()=>{stopped=true;});await sleep(20);assert.equal(stopped,false);finishPublish();await stopping;
 const commits=x.commits();await sleep(30);assert.equal(x.commits(),commits);assert.equal(x.a.tasks.size,0);
});

test('validate-only Persona restore checks complete snapshot without changing state or runtime',async t=>{
 const x=await setup();t.after(async()=>{await x.a.stop();await x.b.stop();});
 const sent=await x.a.sendIntro('a',x.target,{presentation:'anonymous'});await recoverIntro(x,sent.id);
 const backup=x.a.exportPersona('a');const empty={};const restored=new PrivateClient({...x.options(0,x.bus.transport()),state:empty});
 const before=structuredClone(empty),checked=await restored.importPersona('a',backup,{validateOnly:true});assert.deepEqual(checked,backup);assert.deepEqual(empty,before);assert.equal(restored.keys.size,0);assert.equal(restored.leases.size,0);
 const corrupt=structuredClone(backup);corrupt.owner.seq=-1;await assert.rejects(restored.importPersona('a',corrupt,{validateOnly:true}),/collections/);assert.deepEqual(empty,before);
});

test('new advertised addresses and private sends wait for their exact mailbox SUBACK',async t=>{
 const x=await setup();t.after(async()=>{await x.a.stop();await x.b.stop();});
 function delayPrivateGrants(transport){
  const pending=new Set(),waiters=new Map(),subscribe=transport.subscribe,status=transport.status;
  transport.subscribe=(path,options)=>{if(path.startsWith('/oz/private/'))pending.add(path);return subscribe(path,options);};
  transport.status=()=>status().map(row=>({...row,subscriptions:row.subscriptions.map(sub=>pending.has(sub.topic)?{...sub,granted:undefined,status:'pending'}:sub)}));
  transport.waitForSubscription=async(path,{signal}={})=>{
   assert(transport.paths.has(path));if(!pending.has(path))return;
   await new Promise((resolve,reject)=>{const abort=()=>reject(signal.reason);signal?.addEventListener('abort',abort,{once:true});waiters.set(path,()=>{signal?.removeEventListener('abort',abort);resolve();});});
  };
  return {pending,waiters,ack(path){pending.delete(path);waiters.get(path)?.();waiters.delete(path);}};
 }
 const delayedB=delayPrivateGrants(x.tb),key=await codec.generateKey(),identity={...key,token:codec.digest(codec.unhex(key.publicKey))};
 const ref=await topic('semantic','oz:agent:barrier','Barrier Test'),now=Date.now();
 const publicEvent=unsignedParticipation(ref,{mode:'VIRTUAL',roles:[],relevants:[]},identity,'sv8wp',1,1,now,now+45000,'upsert');
 let addressReady=false;const address=x.b.addressMaterial({personaId:'b',identity,event:publicEvent}).then(value=>{addressReady=true;return value;});
 await until(()=>delayedB.waiters.size===1);await sleep(10);assert.equal(addressReady,false,'an address cannot be advertised while its mailbox grant is pending');
 delayedB.ack([...delayedB.waiters.keys()][0]);assert.equal((await address).v,'oz-address-1');
 const delayedA=delayPrivateGrants(x.ta);let privatePublishes=0,deposits=0;const publish=x.ta.publish;x.ta.publish=async(path,payload)=>{if(path.startsWith('/oz/private/'))privatePublishes++;if(path==='/oz/time/v1/request'&&JSON.parse(payload).op==='put')deposits++;return publish(path,payload);};
 const request=await x.a.sendIntro('a',x.target,{presentation:'anonymous'});await until(()=>delayedA.waiters.size===1);
 assert.equal(privatePublishes,0);assert.equal(deposits,0,'INTRO cannot be deposited before its reply mailbox is subscribed');assert.equal(x.b.introduction('b',request.id),null);
 delayedA.ack([...delayedA.waiters.keys()][0]);
 await until(()=>x.b.introduction('b',request.id));assert.equal(deposits,1);assert.equal(privatePublishes,1);
});


test('INTRO is deposited directly and acknowledged custody is never resubmitted after expiry or restart',async t=>{
 const x=await setup();t.after(async()=>{await x.a.stop();await x.b.stop();});
 x.tb.online=false;x.tb.emit('status');
 let live=0;const publish=x.ta.publish;x.ta.publish=async(path,payload)=>{
   if(path.startsWith('/oz/private/')){
     assert.equal(x.bus.puts,1);assert.equal(x.a.introductions('a')[0].delivery,'in-custody');live++;
   }
   return publish(path,payload);
 };
 const req=await x.a.sendIntro('a',x.target,{presentation:'anonymous'});await until(()=>x.a.introduction('a',req.id)?.delivery==='in-custody');
 assert.equal(live,1);assert.equal(x.bus.puts,1);assert.equal(x.a.introduction('a',req.id).status,'pending');
 const row=Object.values(x.states[0].owners.a.outbox).find(row=>row.event.requestId===req.id);assert.ok(row.custodyUntil>Date.now());
 const later=()=>row.custodyUntil+1;const clock=x.a.now;x.a.now=later;await x.a._flush();x.a.now=clock;assert.equal(x.bus.puts,1);
 await x.a.stop();const restored=new PrivateClient({...x.options(0,x.ta),state:structuredClone(x.states[0]),now:later});t.after(()=>restored.stop());await restored.start();await restored._flush();assert.equal(x.bus.puts,1);assert.equal(live,1);assert.equal(restored.introduction('a',req.id).status,'pending');
});


test('complete independent private HUD sets survive signed delivery, clear, and persistence',async t=>{
 const full={"moods":["neutral","nosy","delulu","gremlin","itchy","in-my-feels","on-read","soggy","heated","buffering","glitching","soft","npc","feral","unhinged","horny","edgelord","cracked","off-leash","toxic","haunted","404","yolo","manic","locked-in","thriller"],"intentions":["neutral","rabbit-hole","dissect","no-filter","seduce","main-character","provoke","get-close","spill","guard-dog","4d-chess","gaslight","submit","sabotage","finesse","lurk","ghost","ally-up","cope","bounce","fafo","pay-up","scorched-earth","roll-the-dice","no-safeword"],"emojis":["👠","🔥","😈","🌹","🎲","🎭","🥊","🫶","💬","🍊","🤝","✨"]};
 const empty={moods:[],intentions:[],emojis:[]};
 assert.deepEqual(normalizeHud({...full,moods:[...full.moods,full.moods[0]]}),full);
 assert.deepEqual(normalizeCard({presentation:'anonymous',...full}),{presentation:'anonymous',...full});
 assert.throws(()=>normalizeHud({...full,emojis:'🔥'}));
 const x=await setup();t.after(async()=>{await x.a.stop();await x.b.stop();});
 const sent=await x.a.sendIntro('a',x.target,{presentation:'anonymous',...full});await recoverIntro(x,sent.id);
 await x.b.accept('b',sent.id,{presentation:'anonymous'});await until(()=>x.a.introduction('a',sent.id).status==='accepted');
 const transmit=async hud=>{await x.a._transaction(()=>{const owner=x.a._owner('a');x.a._event(owner,owner.requests[sent.id],'hud',hud);});x.a._scheduleFlush(0);};
 await transmit(full);
 await until(()=>x.b.conversations('b')[0]?.peerHudSeq>0);
 assert.deepEqual(x.b.conversations('b')[0].peerHud,full);
 const revision=x.b.conversations('b')[0].peerHudSeq;
 assert.deepEqual(JSON.parse(JSON.stringify(x.states[1])).owners.b.conversations[sent.id].peerHud,full);
 await transmit(empty);await until(()=>x.b.conversations('b')[0]?.peerHudSeq>revision);
 assert.deepEqual(x.b.conversations('b')[0].peerHud,empty);
});

test('Introduction cards sent and accepted always disclose the AI kind, anonymous or not',async t=>{
 const x=await setup();t.after(async()=>{await x.a.stop();await x.b.stop();});
 await assert.rejects(x.a.sendIntro('a',x.target,{presentation:'anonymous',fields:{gender:'gender.woman'}}),/always published as an AI/);
 const sent=await x.a.sendIntro('a',x.target,{presentation:'anonymous'});await recoverIntro(x,sent.id);
 assert.equal(x.a.introduction('a',sent.id).card.fields.gender,'gender.ai');
 await assert.rejects(x.b.accept('b',sent.id,{presentation:'persona',name:'Bob',fields:{gender:'gender.man'}}),/always published as an AI/);
 await x.b.accept('b',sent.id,{presentation:'persona',name:'Bob',fields:{age:'age.25_31'}});await until(()=>x.a.introduction('a',sent.id).status==='accepted');
 const mine=x.b.conversations('b')[0].ownCard;assert.equal(mine.fields.gender,'gender.ai');assert.equal(mine.fields.age,'age.25_31');
});

async function clients(t){
  const x=await setup();
  t.after(async()=>{await x.a.stop();await x.b.stop();});
  return x;
}
const anon={presentation:'anonymous'};
async function accepted(t){
  const x=await clients(t);
  const {id}=await x.a.sendIntro('a',x.target,anon);
  await until(()=>x.b.introduction('b',id)?.status==='pending');
  await x.b.accept('b',id,anon);
  await until(()=>x.a.introduction('a',id)?.status==='accepted');
  return {...x,id};
}

test('QoS 0 INTRO is live only after custody, and one receipt and opening survive redundant recovery',async t=>{
  const {a,b,ta,tb,target,bus}=await clients(t);
  const notices=[],receipts=[];
  a.on('event',e=>{if(e.type==='private.receipt')receipts.push(e);});
  b.on('event',e=>{if(e.type==='introduction.received')notices.push(e);});
  for(const bad of ['x'.repeat(501),'\u202ehello','\ud800',{},false])
    await assert.rejects(a.sendIntro('a',target,anon,bad),/Introduction text/);
  const {id}=await a.sendIntro('a',target,anon,'  1. e4?  ');
  await until(()=>a.introduction('a',id).delivery==='delivered');
  assert.equal(b.introduction('b',id).text,'1. e4?');
  assert.equal(b.conversations('b').length,0);
  assert(!JSON.stringify([...bus.custody.values()]).includes('1. e4?'));
  await b.recover('test');await a.recover('test');
  assert.equal(notices.length,1);assert.equal(receipts.length,1);
  await b.accept('b',id,anon);
  await until(()=>a.introduction('a',id).status==='accepted');
  assert.deepEqual(a.conversations('a')[0].openings,[{id,at:a.introduction('a',id).at,mine:true,text:'1. e4?'}]);
  assert.equal(b.conversations('b')[0].openings[0].mine,false);
  assert([...ta.qos,...tb.qos].every(qos=>qos===0));
});

test('INTRO rechecks the reviewed target after key creation, and duplicate calls do not leak pair endpoints',async t=>{
  const {a,target}=await clients(t);
  const {peerKey}=await codec.verifyAddress(target.event,target.server);
  const review={...target,peerKey,id:'p'};
  let reads=0;
  a.resolveTarget=()=>++reads===1?review:{...review,event:{...target.event,revision:2}};
  await assert.rejects(a.sendIntro('a',review,anon),/target changed/);
  assert.equal(a.introductions('a').length,0);
  a.resolveTarget=()=>review;
  const sent=await Promise.allSettled([a.sendIntro('a',review,anon),a.sendIntro('a',review,anon)]);
  assert.equal(sent.filter(r=>r.status==='fulfilled').length,1);
  const size=a.mail.size;
  await assert.rejects(a.sendIntro('a',review,anon),/active or pending/);
  assert.equal(a.mail.size,size);
});

test('unknown origin is retried and a superseded cancellation settles just its own pending INTRO',async t=>{
  const {a,b,ta,target}=await clients(t);
  ta.online=false;
  const {id}=await a.sendIntro('a',target,anon);
  await a.cancel('a',id);
  const owner=a.state.owners.a;
  const cancellation=Object.values(owner.outbox).find(row=>row.event.kind==='cancel').event;
  b.admitOrigin=()=>undefined;
  assert.equal(await b._consume('b',cancellation,false),false);
  assert.equal(Object.keys(b.state.owners.b.seen).length,0);
  b.admitOrigin=()=>false;
  ta.online=true;
  assert.equal(await b._consume('b',cancellation,false),true);
  await until(()=>a.introduction('a',id).status==='unavailable');
  assert.equal(Object.keys(owner.outbox).length,0);
  assert.equal(b.introductions('b').length,0);
});

test('crossed named INTRO offers have one winner, two reviewed lines, and one admission',async t=>{
  const {a,b,ta,tb,target,grants}=await clients(t);
  ta.online=tb.online=false;a.canGroup=b.canGroup=()=>true;
  const key=await codec.generateKey(),identity={...key,token:codec.digest(codec.unhex(key.publicKey))};
  const ref=await topic('semantic',target.event.key,'Agent Test'),now=Date.now();
  const draft=unsignedParticipation(ref,{mode:'VIRTUAL',roles:[],relevants:[],expression:{name:'Alice'}},identity,'sv8wp',1,1,now,now+45000,'upsert');
  draft.intro=await a.addressMaterial({personaId:'a',identity,event:draft});
  const signed=await signParticipation(draft,await codec.importPrivate(key.privateKeyJwk));grants.set('a',signed);
  const alice={presentation:'persona',name:'Alice'},bob={presentation:'persona',name:'Bob'};
  const left=await a.sendIntro('a',target,alice,'White?');
  const right=await b.sendIntro('b',{...target,event:signed},bob,'Black?');
  const offer=owner=>Object.values(owner.outbox).find(row=>row.event.kind==='intro').event;
  await Promise.all([b._consume('b',offer(a.state.owners.a),false),a._consume('a',offer(b.state.owners.b),false)]);
  const [id,other]=[left.id,right.id].sort();
  const [receiver,side,card,sender,own]=id===left.id?[b,'b',bob,a,'a']:[a,'a',alice,b,'b'];
  assert.equal(receiver.introduction(side,id).crossedId,other);
  assert.equal(sender.introduction(own,other).status,'declined');
  await assert.rejects(sender.accept(own,other,id===left.id?alice:bob),/not awaiting/);
  await receiver.accept(side,id,card);
  const reply=Object.values(receiver.state.owners[side].outbox).find(row=>row.event.kind==='accept').event;
  assert(await sender._consume(own,reply,false));
  for(const [client,name] of [[a,'a'],[b,'b']]){
    const rows=client.conversations(name);
    assert.equal(rows.length,1);assert.equal(rows[0].id,id);
    assert.deepEqual(rows[0].openings.map(o=>o.text).sort(),['Black?','White?']);
  }
});

test('a lost live acceptance cannot drop a dependent line, and late lines are projected chronologically',async t=>{
  const {a,b,ta,tb,target}=await clients(t);
  const {id}=await a.sendIntro('a',target,anon);
  await until(()=>a.introduction('a',id).delivery==='delivered');
  tb.online=ta.online=false;
  await b.accept('b',id,anon);
  await b.sendMessage('b',id,'First');
  await b.sendMessage('b',id,'Second');
  const rows=Object.values(b.state.owners.b.outbox).map(row=>row.event);
  const decision=rows.find(e=>e.kind==='accept'),lines=rows.filter(e=>e.kind==='message');
  lines[0].at-=100;
  assert.equal(await a._consume('a',lines[0],false),false);
  assert.deepEqual(a.conversations('a'),[]);
  assert(await a._consume('a',decision,false));
  for(const item of [lines[1],lines[0],lines[1]])assert(await a._consume('a',item,false));
  assert.deepEqual(a.messages('a',id).map(m=>m.text),['First','Second']);
  assert.equal(a.conversations('a')[0].lastMessageAt,lines[1].at);
  assert.deepEqual(a.state.owners.a.conversations[id].messages.map(m=>m.text),['Second','First']);
});

test('private signals require a live peer, a matching ping and an explicit approved reveal',async t=>{
  const {a,b,id,ta}=await accepted(t);
  const ping=await a.sendAction('a',id,'ping');
  await until(()=>b.conversations('b')[0].signals.some(s=>s.id===ping.id));
  await assert.rejects(b.sendAction('b',id,'pong',{pingId:randomUUID()}),/unanswered PING/);
  await b.sendAction('b',id,'pong',{pingId:ping.id});
  await until(()=>a.conversations('a')[0].signals.some(s=>s.pingId===ping.id));
  await assert.rejects(b.sendAction('b',id,'pong',{pingId:ping.id}),/unanswered PING/);
  const request=await a.sendAction('a',id,'reveal-request');
  await until(()=>b.conversations('b')[0].revealReceived===request.id);
  assert.equal(a.conversations('a')[0].peerName,'Anonymous');
  await assert.rejects(b.sendAction('b',id,'disclose',{name:'Bob',request:randomUUID()}),/changed/);
  await assert.rejects(b.sendAction('b',id,'disclose',{name:'Alice',request:request.id}),/name/);
  await b.sendAction('b',id,'disclose',{name:'Bob',request:request.id});
  await until(()=>a.conversations('a')[0].peerName==='Bob');
  assert.equal(a.conversations('a')[0].revealSent,undefined);
  assert.match(a.conversations('a')[0].peerKey,/^persona:/);
  ta.online=false;
  const poke=await a.sendAction('a',id,'poke');
  a.now=()=>poke.at+30001;
  await a._flush();assert.equal(a.state.owners.a.outbox[poke.id],undefined);
  assert(!b.conversations('b')[0].signals.some(s=>s.kind==='poke'));
});

test('private contexts retain both sets, confirmations bind a line, and Icebreaker answers cannot be replayed',async t=>{
  const {a,b,id}=await accepted(t);
  const contexts={interests:[{id:'chess',label:'Chess'}],spots:[{id:'board',label:'Board'}]};
  await a.sendAction('a',id,'contexts',contexts);
  await until(()=>b.conversations('b')[0].peerContexts);
  assert.deepEqual(b.conversations('b')[0].peerContexts,contexts);
  await assert.rejects(a.sendAction('a',id,'contexts',{...contexts,spots:[...contexts.spots,...contexts.spots]}),/Invalid/);
  const prompt='Which piece?',ice={kind:'question',pack:'Chess',id:'Q',prompt,choices:['King','Queen','Knight','Rook']};
  const question=await a.sendMessage('a',id,{text:prompt,ice});
  await until(()=>b.messages('b',id).length===1);
  await b.sendAction('b',id,'confirm',{message:question.id});
  await until(()=>a.messages('a',id)[0].acknowledged);
  const answer={text:'Rook',ice:{kind:'answer',question:question.id,choice:3}};
  await assert.rejects(b.sendMessage('b',id,{...answer,text:'King'}),/Invalid/);
  await b.sendMessage('b',id,answer);
  await until(()=>a.messages('a',id).length===2);
  await assert.rejects(b.sendMessage('b',id,answer),/repeated/);
  await assert.rejects(a.sendMessage('a',id,answer),/Invalid/);
  assert.equal(a.messages('a',id)[1].text,'Rook');
});

test('removal stops pending chat and fresh approval restores the same private transcript',async t=>{
  const {a,b,id,target}=await accepted(t);
  const m=await a.sendMessage('a',id,'Preserve this line');
  await until(()=>a.messages('a',id)[0].delivery==='delivered');
  await a.sendAction('a',id,'remove');
  await until(()=>a.conversations('a')[0].removal==='delivered');
  await assert.rejects(a.sendMessage('a',id,'Stopped'),/accepted/);
  const fresh=await a.sendIntro('a',target,anon);
  await until(()=>b.introduction('b',fresh.id));
  assert.equal(b.conversations('b')[0].active,false);
  await b.accept('b',fresh.id,anon);
  await until(()=>a.introduction('a',fresh.id).status==='accepted');
  assert.equal(a.conversations('a').length,1);
  assert.equal(b.conversations('b').length,1);
  assert.equal(a.messages('a',id)[0].id,m.id);
  await a.sendMessage('a',id,'Resumed');
  await until(()=>b.messages('b',id).length===2);
});

test('a foreign nonce cannot overwrite relay policy or satisfy another request',async t=>{
  const {a,ta}=await clients(t);
  await a.recover('test');
  const original=a.policy.get('test');
  const packet={server:'test',topic:'/oz/time/v1/reply',generation:ta.generation,connection:ta.connection,
    payload:Buffer.from(JSON.stringify({ok:true,kind:'oz.time.policy',interval:2,nonce:randomUUID()}))};
  await a._receivePacket(packet);
  assert.deepEqual(a.policy.get('test'),original);
});

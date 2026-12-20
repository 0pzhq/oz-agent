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
 transport(){const t=new EventEmitter();t.paths=new Set();t.online=true;t.generation=1;t.connection=1;t.status=()=>[{id:'test',state:t.online?'READY':'STOPPED',generation:t.generation,lastConnection:t.connection,subscriptions:[...t.paths].map(topic=>({topic,qos:1,granted:1,status:'acknowledged'}))}];t.subscribe=(path)=>{t.paths.add(path);return()=>t.paths.delete(path);};t.waitForSubscription=async path=>assert.ok(t.paths.has(path));t.publish=async(path,payload)=>{if(!t.online)throw Error('Offline');if(path==='/oz/time/v1/request'){await this.time(t,JSON.parse(payload));return {qos:1};}for(const other of this.clients)if(other.online&&other.paths.has(path))queueMicrotask(()=>other.emit('message',{server:'test',topic:path,payload:Buffer.from(payload),retain:false,generation:other.generation,connection:other.connection}));return {qos:1};};this.clients.push(t);return t;}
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
 delayedA.ack([...delayedA.waiters.keys()][0]);await recoverIntro(x,request.id);assert.equal(deposits,1);assert.equal(privatePublishes,0);
});


test('INTRO is deposited directly and acknowledged custody is never resubmitted after expiry or restart',async t=>{
 const x=await setup();t.after(async()=>{await x.a.stop();await x.b.stop();});
 x.tb.online=false;x.tb.emit('status');
 let live=0;const publish=x.ta.publish;x.ta.publish=async(path,payload)=>{if(path.startsWith('/oz/private/'))live++;return publish(path,payload);};
 const req=await x.a.sendIntro('a',x.target,{presentation:'anonymous'});await until(()=>x.a.introduction('a',req.id)?.delivery==='in-custody');
 assert.equal(live,0);assert.equal(x.bus.puts,1);assert.equal(x.a.introduction('a',req.id).status,'pending');
 const row=Object.values(x.states[0].owners.a.outbox).find(row=>row.event.requestId===req.id);assert.ok(row.custodyUntil>Date.now());
 const later=()=>row.custodyUntil+1;const clock=x.a.now;x.a.now=later;await x.a._flush();x.a.now=clock;assert.equal(x.bus.puts,1);
 await x.a.stop();const restored=new PrivateClient({...x.options(0,x.ta),state:structuredClone(x.states[0]),now:later});t.after(()=>restored.stop());await restored.start();await restored._flush();assert.equal(x.bus.puts,1);assert.equal(live,0);assert.equal(restored.introduction('a',req.id).status,'pending');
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

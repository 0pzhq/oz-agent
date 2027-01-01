import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp, readFile, rm, unlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {AgentService} from '../src/service.mjs';
import {StateStore} from '../src/store.mjs';
import {openBackup, sealBackup} from '../src/identity.mjs';
import * as privateCodec from '../src/private-codec.mjs';

const bundleRoot=dirname(dirname(fileURLToPath(import.meta.url)));
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,description='condition',timeout=6000){
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline){const result=await check();if(result)return result;await delay(10);}
  throw Error('Timed out waiting for '+description);
}
async function drain(service){
  await Promise.allSettled([...service.discovery.jobs.values()]);
  await service.discovery.incoming;await service.private.queue;await service.store.queue;
}

/** A deterministic, non-retaining exact-topic broker; custody checks real signatures. */
class Relay {
  constructor(){this.clients=[];this.custody=new Map();this.operations=[];}
  transport(){const transport=new FakeTransport(this);this.clients.push(transport);return transport;}
  deliver(transport,topic,payload,overrides={}){
    if(!transport.online||!transport.leases.has(topic))return;
    const frame={server:'test',topic,payload:Buffer.from(payload),retain:false,
      generation:transport.generation,connection:transport.lastConnection,...overrides};
    queueMicrotask(()=>transport.emit('message',frame));
  }
  async publish(source,topic,payload){
    if(topic==='/oz/time/v1/request')return this.time(source,JSON.parse(payload));
    let packet;try{packet=JSON.parse(payload);}catch{}
    if(packet?.kind==='OZ_MEMORY_REQUEST'){
      this.deliver(source,topic,JSON.stringify({v:'oz-memory-1',kind:'OZ_NETWORK_MEMORY',context:topic,
        snapshot:randomUUID(),part:0,rows:[],complete:true,empty:true,interval:15}));return;
    }
    for(const client of this.clients)this.deliver(client,topic,payload);
  }
  async time(transport,request){
    this.operations.push(request.op);
    let response={ok:true,nonce:request.nonce};
    if(request.op==='policy')response={...response,kind:'oz.time.policy',protocol:'OZ-052',interval:300,
      capabilities:['persona-consolidation-v2','cleanup-batch','shared-network-memory-v1'],
      memoryBroadcastSeconds:15,consolidatePersonas:32,consolidateEndpoints:256,dropBatchIDs:128};
    else if(request.op==='put'){
      const material=privateCodec.encode(['oz-time-1',request.op,request.nonce,request.at,request.key,
        request.to,request.id,privateCodec.digest(Buffer.from(request.sealed)),request.cursor]);
      assert.equal(await privateCodec.verify(request.key,request.sig,material),true);
      const expires=Date.now()+604800000;
      this.custody.set(request.to+'/'+request.id,{id:request.id,source:request.key,to:request.to,sealed:request.sealed,expires});
      response.expires=expires;
    }else if(request.op==='consolidate'){
      const hash=privateCodec.digest(privateCodec.encode(request.personas.map(p=>[p.id,p.endpoints.map(e=>e.key)]))),rows=[];
      for(const persona of request.personas)for(const endpoint of persona.endpoints){
        const material=privateCodec.encode(['oz-time-2','consolidate',request.nonce,request.at,persona.id,endpoint.key,hash,request.cursor]);
        assert.equal(await privateCodec.verify(endpoint.key,endpoint.sig,material),true);
        for(const record of this.custody.values())if(record.to===endpoint.key)rows.push({persona:persona.id,key:endpoint.key,record});
      }
      response={...response,v:'oz-time-2',op:'consolidate',rows,complete:true,next:''};
    }else if(request.op==='drop-batch'){
      const hash=privateCodec.digest(privateCodec.encode(request.items.map(e=>[e.key,e.ids]))),results=[];
      for(const item of request.items){
        assert.equal(await privateCodec.verify(item.key,item.sig,privateCodec.encode(['oz-time-2','drop-batch',request.nonce,request.at,item.key,hash])),true);
        for(const id of item.ids)results.push({key:item.key,id,status:this.custody.delete(item.key+'/'+id)?'removed':'absent'});
      }
      response={...response,v:'oz-time-2',op:'drop-batch',results};
    }else throw Error('Unexpected custody operation '+request.op);
    this.deliver(transport,'/oz/time/v1/reply',JSON.stringify(response));
  }
}
class FakeTransport extends EventEmitter {
  constructor(relay){
    super();this.relay=relay;this.online=false;this.generation=0;this.lastConnection=0;
    this.leases=new Map();this.published=[];this.leaseId=0;this.state='STOPPED';
  }
  status(){return [{id:'test',state:this.state,generation:this.generation,lastConnection:this.lastConnection,
    subscriptions:[...this.leases].map(([topic,owners])=>({topic,qos:Math.max(...[...owners.values()].map(o=>o.qos)),granted:Math.max(...[...owners.values()].map(o=>o.qos)),
      status:this.online?'acknowledged':'pending',owners:[...owners.keys()]}))}];}
  changed(){this.emit('status',this.status());}
  subscribe(topic,{qos=0,owner}={}){
    const id=owner??'lease:'+ ++this.leaseId;
    let owners=this.leases.get(topic);if(!owners)this.leases.set(topic,owners=new Map());owners.set(id,{qos});
    queueMicrotask(()=>this.changed());let active=true;
    return ()=>{if(!active)return;active=false;owners.delete(id);if(!owners.size)this.leases.delete(topic);queueMicrotask(()=>this.changed());};
  }
  async waitForSubscription(topic){assert.ok(this.online&&this.leases.has(topic),'Exact filter must be acknowledged');}
  async start(){this.online=true;this.state='READY';this.generation++;this.lastConnection=Math.max(Date.now(),this.lastConnection+1);this.changed();return this.status();}
  disconnect(){this.online=false;this.state='BACKOFF';this.changed();}
  async stop(){this.online=false;this.state='STOPPED';this.changed();}
  async publish(topic,payload,{qos=0,server='test',retain=false,signal}={}){
    assert.equal(server,'test');assert.equal(retain,false);if(!this.online)throw Error('Offline');signal?.throwIfAborted();
    const text=Buffer.isBuffer(payload)?payload.toString():String(payload);
    this.published.push({topic,payload:text,qos,generation:this.generation});
    await this.relay.publish(this,topic,text);
    return {server,status:qos?'broker-acknowledged':'sent',qos};
  }
  participation(action){return this.published.filter(row=>{let packet;try{packet=JSON.parse(row.payload);}catch{}return packet?.kind==='participant'&&(!action||packet.action===action);});}
}
async function environment(t){
  const directory=await mkdtemp(join(tmpdir(),'oz-agent-service-'));
  const relay=new Relay(),services=[];
  t.after(async()=>{for(const service of services)await service.close();await rm(directory,{recursive:true,force:true});});
  async function open(name='a'){
    const transport=relay.transport();
    const service=new AgentService({dataDir:join(directory,name),bundleRoot,transport,connect:false,
      catalogFetchImpl:async()=>{throw Error('Simulated catalog offline');},refreshCatalog:false});
    await service.open();services.push(service);return service;
  }
  return {directory,relay,open,services};
}
function beaconInput(service,personaId,overrides={}){
  const topic=service.catalog.search('music',{limit:1})[0];assert.ok(topic?.id);
  return {personaId,topicId:topic.id,latitude:32.0853,longitude:34.7818,precision:5,
    participation:{mode:'VIRTUAL',roles:['exploring'],relevants:[],expression:{name:service.persona(personaId).name}},...overrides};
}
async function pair(t){
  const env=await environment(t),a=await env.open('alice'),b=await env.open('bob');
  const alice=await a.createPersona({name:'Alice'}),bob=await b.createPersona({name:'Bob'});
  const beaconA=await a.discovery.create(beaconInput(a,alice.id)),beaconB=await b.discovery.create(beaconInput(b,bob.id));
  await a.transport.start();await b.transport.start();
  await until(()=>a.discovery.peers(alice.id).some(p=>p.online&&p.event?.intro)&&b.discovery.peers(bob.id).some(p=>p.online&&p.event?.intro),'mutual signed presence and contact proof');
  return {...env,a,b,alice,bob,beaconA,beaconB};
}

test('real service keeps Persona identities and shared leases separate; status bursts do not spam Beacons',async t=>{
  const env=await environment(t),service=await env.open();
  const alice=await service.createPersona({name:'Alice'}),work=await service.createPersona({name:'Work'});
  const first=await service.discovery.create(beaconInput(service,alice.id));
  const second=await service.discovery.create(beaconInput(service,work.id));
  assert.notEqual(first.token,second.token);assert.equal(service.transport.participation().length,0);
  await service.transport.start();await until(()=>service.discovery.list().every(row=>row.status==='published'),'all scope publications');await drain(service);
  const initial=service.transport.participation('upsert').length;
  assert.equal(initial,6); // three precisions, two independently signed Beacons
  for(let i=0;i<100;i++)service.transport.changed();await drain(service);await delay(30);
  assert.equal(service.transport.participation('upsert').length,initial);
  const endpoints=Object.values(service.store.data.private.endpoints).filter(e=>e.role==='scope');
  assert.equal(endpoints.length,2);assert.notEqual(endpoints[0].box,endpoints[1].box);
  assert.ok(endpoints.every(e=>Buffer.from(service.store.data.installation.publicKey,'base64url').toString('hex')!==e.sign));
  await service.discovery.remove(first.id);await drain(service);
  assert.equal(service.discovery.list(work.id).length,1);
  assert.equal(service.transport.status()[0].subscriptions.filter(s=>s.topic.startsWith('/oz/geohash/')).length,6);
  service.transport.disconnect();await service.transport.start();
  await until(()=>service.transport.participation('upsert').filter(row=>row.generation===2).length===3,'one renewal after reconnect');
  for(let i=0;i<25;i++)service.transport.changed();await drain(service);
  assert.equal(service.transport.participation('upsert').filter(row=>row.generation===2).length,3);
});

test('two complete services discover, explicitly accept an Introduction, exchange messages, and restore encrypted private state',async t=>{
  const x=await pair(t),peer=x.a.discovery.peers(x.alice.id)[0];
  const request=await x.a.private.sendIntro(x.alice.id,peer,{presentation:'persona',name:'Alice'});
  await until(()=>['in-custody','delivered'].includes(x.a.private.introduction(x.alice.id,request.id)?.delivery),'acknowledged INTRO deposit');
  await until(async()=>{await x.b.private.recover('test');return x.b.private.introductions(x.bob.id).length===1;},'incoming Introduction').catch(error=>{
    t.diagnostic(JSON.stringify({aError:x.a.private.lastError,bError:x.b.private.lastError,
      aPending:x.a.private.state.owners[x.alice.id]?.outbox,bRequests:x.b.private.state.owners[x.bob.id]?.requests,
      published:x.a.transport.published.map(row=>({topic:row.topic,qos:row.qos})),leases:[...x.b.transport.leases.keys()]}));throw error;
  });
  assert.equal(x.b.private.conversations(x.bob.id).length,0);
  await x.b.private.accept(x.bob.id,request.id,{presentation:'persona',name:'Bob'});
  await until(()=>x.a.private.introduction(x.alice.id,request.id).status==='accepted','acceptance');
  const sent=await x.a.private.sendMessage(x.alice.id,request.id,{text:'Encrypted service integration message.'});
  await until(()=>x.b.private.messages(x.bob.id,request.id).some(row=>row.id===sent.id),'private delivery');
  await until(()=>x.a.private.messages(x.alice.id,request.id).find(row=>row.id===sent.id)?.delivery==='delivered','recipient receipt');
  const before=structuredClone(x.b.private.messages(x.bob.id,request.id));
  const privatePacket=x.a.transport.published.findLast(row=>row.topic.startsWith('/oz/private/'));
  assert.ok(privatePacket,'Private envelope must have used the exact private mailbox');
  const packet=JSON.parse(privatePacket.payload),ciphertext=Buffer.from(packet[2],'base64');ciphertext[5]^=1;packet[2]=ciphertext.toString('base64');
  x.relay.deliver(x.b.transport,privatePacket.topic,JSON.stringify(packet));
  x.relay.deliver(x.b.transport,privatePacket.topic,privatePacket.payload); // valid replay
  await delay(50);await drain(x.b);assert.deepEqual(x.b.private.messages(x.bob.id,request.id),before);
  const installation=structuredClone(x.a.store.data.installation),apiToken=x.a.apiToken;
  const identity=structuredClone(x.a.store.data.beacons[x.beaconA.id].identity);
  await x.a.close();
  const bytes=await readFile(join(x.directory,'alice/state.enc'));
  assert.equal(bytes.subarray(0,6).toString(),'OZAG1\n');
  assert.equal(bytes.includes(Buffer.from('Encrypted service integration message.')),false);
  assert.equal(bytes.includes(Buffer.from(identity.privateKeyJwk.d)),false);
  const restored=await x.open('alice');
  assert.deepEqual(restored.store.data.installation,installation);assert.equal(restored.apiToken,apiToken);
  assert.deepEqual(restored.store.data.beacons[x.beaconA.id].identity,identity);
  assert.equal(restored.private.introduction(x.alice.id,request.id).status,'accepted');
  assert.equal(restored.private.messages(x.alice.id,request.id).filter(row=>row.id===sent.id).length,1);
  assert.equal(restored.private.messages(x.alice.id,request.id).find(row=>row.id===sent.id).delivery,'delivered');
});

test('offline Persona deletion survives restart and sends only pending withdrawals',async t=>{
  const x=await environment(t),service=await x.open();
  const persona=await service.createPersona({name:'Retired Persona'});
  const beacon=await service.discovery.create(beaconInput(service,persona.id));
  await service.transport.start();await until(()=>service.discovery.get(beacon.id).status==='published','published Beacon');await drain(service);
  service.transport.disconnect();await service.deletePersona(persona.id);
  const retired=service.store.data.beacons[beacon.id];assert.equal(retired.intended,false);assert.equal(retired.pendingWithdrawal.length,3);
  assert.equal(Object.keys(service.store.data.private.endpoints).length,0);
  await service.close();const restored=await x.open();
  assert.equal(restored.personas().length,0);assert.equal(restored.store.data.beacons[beacon.id].intended,false);
  await restored.transport.start();
  await until(()=>restored.store.data.beacons[beacon.id].pendingWithdrawal.length===0,'pending withdrawal flush');
  assert.equal(restored.transport.participation('upsert').length,0);
  assert.equal(restored.transport.participation('withdraw').length,3);
});

test('encrypted Persona backup restores stable identities paused, rejects corruption, and resumes only on explicit demand',async t=>{
  const x=await environment(t),source=await x.open('source'),destination=await x.open('destination');
  const persona=await source.createPersona({name:'Backed up Persona'}),beacon=await source.discovery.create(beaconInput(source,persona.id));
  await source.transport.start();await until(()=>source.discovery.get(beacon.id).status==='published','source Beacon');await drain(source);
  const passphrase='A complete test backup passphrase.';
  const backup=await source.exportPersona(persona.id,passphrase);
  await assert.rejects(destination.importPersona(backup,'The wrong passphrase.'),/backup or passphrase/i);
  const tampered=structuredClone(backup),body=Buffer.from(tampered.body,'base64');body[9]^=1;tampered.body=body.toString('base64');
  await assert.rejects(destination.importPersona(tampered,passphrase),/backup or passphrase/i);
  assert.equal(destination.personas().length,0);
  const imported=await destination.importPersona(backup,passphrase);assert.equal(imported.participation,'paused');
  assert.deepEqual(destination.store.data.beacons[beacon.id].identity,source.store.data.beacons[beacon.id].identity);
  assert.deepEqual(destination.private.exportPersona(persona.id),source.private.exportPersona(persona.id));
  await destination.transport.start();await drain(destination);await delay(30);
  assert.equal(destination.transport.participation().length,0);
  destination.discovery.maxBeacons=0;
  await assert.rejects(destination.resumeBeacon(beacon.id),error=>error.code==='CAPACITY');
  assert.equal(destination.store.data.beacons[beacon.id].intended,false);
  destination.discovery.maxBeacons=256;
  await source.close();await destination.resumeBeacon(beacon.id);
  await until(()=>destination.discovery.get(beacon.id).status==='published','explicitly resumed Beacon');
  assert.equal(destination.transport.participation('upsert').length,3);
  await assert.rejects(destination.importPersona(backup,passphrase),error=>error.code==='PERSONA_EXISTS');
});

test('backup rejects inconsistent geography and private ownership before creating a Persona',async t=>{
  const x=await environment(t),source=await x.open('source'),destination=await x.open('destination');
  const persona=await source.createPersona({name:'Safe restore'}),beacon=await source.discovery.create(beaconInput(source,persona.id));
  await source.transport.start();await until(()=>source.discovery.get(beacon.id).status==='published','source endpoint');await drain(source);
  const passphrase='A complete test backup passphrase.',backup=await source.exportPersona(persona.id,passphrase);
  const decoded=await openBackup(backup,passphrase),badGeo=structuredClone(decoded);
  badGeo.beacons[0].geohash='../../private';
  await assert.rejects(destination.importPersona(await sealBackup(badGeo,passphrase),passphrase));
  assert.equal(destination.personas().length,0);assert.equal(Object.keys(destination.store.data.beacons).length,0);
  const badPrivate=structuredClone(decoded);badPrivate.private.endpoints[0].owner=randomUUID();
  await assert.rejects(destination.importPersona(await sealBackup(badPrivate,passphrase),passphrase));
  assert.equal(destination.personas().length,0);assert.equal(Object.keys(destination.store.data.private.endpoints).length,0);
  assert.equal(Object.keys(destination.store.data.beacons).length,0);
});

test('connection generation fences prevent stale signed presence becoming current after reconnect',async t=>{
  const x=await pair(t);await drain(x.a);await drain(x.b);
  const published=x.b.transport.participation('upsert')[0],old=x.a.transport.status()[0];
  x.a.store.data.peers={};
  const frame={server:'test',topic:published.topic,payload:Buffer.from(published.payload),retain:false,generation:old.generation,connection:old.lastConnection};
  const pending=x.a.discovery.observe(frame);
  x.a.transport.disconnect();await x.a.transport.start();await pending;
  assert.equal(x.a.discovery.peers(x.alice.id).length,0);
  await x.a.discovery.observe(frame);assert.equal(x.a.discovery.peers(x.alice.id).length,0);
});

test('state lock, missing original key, and authenticated-state tampering fail without replacing saved bytes',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'oz-agent-store-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const first=await new StateStore(directory).open();first.data.personas.saved={id:'saved',name:'Preserve me'};await first.save();
  await assert.rejects(new StateStore(directory).open(),error=>error.code==='STATE_LOCKED');
  await first.close();const key=await readFile(join(directory,'storage.key')),saved=await readFile(join(directory,'state.enc'));
  await unlink(join(directory,'storage.key'));
  await assert.rejects(new StateStore(directory).open(),error=>error.code==='MISSING_STORAGE_KEY');
  assert.deepEqual(await readFile(join(directory,'state.enc')),saved);
  await writeFile(join(directory,'storage.key'),key,{mode:0o600});const tampered=Buffer.from(saved);tampered[tampered.length-1]^=1;
  await writeFile(join(directory,'state.enc'),tampered,{mode:0o600});
  await assert.rejects(new StateStore(directory).open());assert.deepEqual(await readFile(join(directory,'state.enc')),tampered);
  await writeFile(join(directory,'state.enc'),saved,{mode:0o600});const restored=await new StateStore(directory).open();
  assert.equal(restored.data.personas.saved.name,'Preserve me');await restored.close();
});

test('Persona restore verifies signed peer grouping and recomputes derived peer identity',async t=>{
  const x=await pair(t),passphrase='qualification peer backup passphrase';
  const envelope=await x.a.exportPersona(x.alice.id,passphrase),payload=await openBackup(envelope,passphrase);
  assert.ok(payload.peers.length);const expected=payload.peers[0].peerKey;
  payload.peers[0].peerKey='untrusted derived identifier';payload.peers[0].groupId='untrusted grouping';
  const restored=await x.open('peer-restore');await restored.importPersona(await sealBackup(payload,passphrase),passphrase);
  assert.equal(restored.store.data.peers[payload.peers[0].id].peerKey,expected);
  const forged=structuredClone(payload),source=Object.values(forged.peers[0].sources).find(s=>s.event.intro);
  assert.ok(source?.event.intro?.groupSig);source.event.intro.groupSig='0'.repeat(128);
  const rejected=await x.open('forged-restore');
  await assert.rejects(rejected.importPersona(await sealBackup(forged,passphrase),passphrase),error=>error.code==='INVALID_BACKUP');
  assert.equal(rejected.personas().length,0);assert.equal(Object.keys(rejected.store.data.peers).length,0);
});

test('People disclosure is separate, scoped, contactable and withdrawn on Beacon change',async t=>{
  const {a,b,alice,bob,beaconA}=await pair(t);
  const id=beaconA.id,other=await b.createPersona({name:'Other'});
  assert.equal(a.people.view(alice.id).enabled,false);
  assert.deepEqual(b.people.list(bob.id),[]);
  await assert.rejects(a.people.configure(alice.id,{beaconIds:[id],art:{avatar:'https://invalid/'}}),{code:'INVALID_INPUT'});
  await assert.rejects(a.people.configure(alice.id,{beaconIds:[id,id]}),{code:'INVALID_INPUT'});
  const profile=await a.people.configure(alice.id,{beaconIds:[id],art:{avatar:'symbol/♜'}});
  const person=await until(()=>b.people.list(bob.id).find(p=>p.current&&p.art?.avatar==='symbol/♜'),'signed People row');
  assert.notEqual(person.event.token,beaconA.token);
  assert.equal(profile.token,person.event.token);
  assert.equal(person.peerKey,b.discovery.peers(bob.id)[0].peerKey);
  assert.equal(person.topics[0].key,beaconA.topic.key);
  assert.deepEqual(b.people.list(other.id),[]);
  assert.throws(()=>b.contact(other.id,person.id));
  const request=await b.private.sendIntro(bob.id,b.contact(bob.id,person.id),{presentation:'persona',name:'Bob'},'Chess?');
  await until(()=>a.private.introductions(alice.id).some(r=>r.id===request.id&&r.text==='Chess?'),'People INTRO');
  assert.equal(a.private.conversations(alice.id).length,0);
  await a.discovery.update(id,{grouped:false});
  assert.equal(a.people.view(alice.id).enabled,false);
  await until(()=>b.people.list(bob.id).length===0,'all area withdrawals');
  await assert.rejects(a.people.configure(alice.id,{beaconIds:[id]}),{code:'INVALID_BEACON'});
});

test('room lines and emoji deduplicate across routes, enforce membership and clear on mutation',async t=>{
  const {a,b,alice,bob,beaconA,beaconB}=await pair(t);
  const send=message=>a.rooms.send(alice.id,beaconA.id,message);
  const read=mark=>b.rooms.read(bob.id,beaconB.id,mark);
  await assert.rejects(send({text:'♟'.repeat(167)}),{code:'INVALID_ROOM_MESSAGE'});
  await assert.rejects(send({emoji:'🤝',target:'0'.repeat(64)}),{code:'INVALID_ROOM_TARGET'});
  await assert.rejects(send({text:'e4',anon:true}));
  assert.throws(()=>b.rooms.read(alice.id,beaconB.id),{code:'ROOM_UNAVAILABLE'});
  const msg=await send({text:'1. e4'});assert.equal(msg.sent,3);
  await send({emoji:'🤝',target:'topic'});await send({emoji:'🤝',target:'topic'});
  await until(()=>read().lines.length&&read().stream.length,'room delivery');
  await Promise.allSettled([...b.rooms.tasks]);
  assert.equal(read().lines.length,1);assert.equal(read().unread,1);
  assert.equal(read().counts.topic['🤝'],1);
  assert.equal(read(true).unread,0);
  assert.equal(a.rooms.read(alice.id,beaconA.id).lines[0].own,true);
  await b.discovery.update(beaconB.id,{precision:3});
  assert.equal(read().lines.length,0);
  await a.discovery.remove(beaconA.id);
  await assert.rejects(send({text:'too late'}),{code:'ROOM_UNAVAILABLE'});
});

test('presence identity survives encrypted backup but restore never opts in or widens a Pin',async t=>{
  const env=await environment(t),a=await env.open('source'),b=await env.open('restored');
  const p=await a.createPersona({name:'Test'}),password='local test passphrase';
  const {topicId,participation}=beaconInput(a,p.id);
  const input={topicId,participation,personaId:p.id,geoMode:'semantic',semantic:{type:'city',identity:'1'.repeat(32),cells:['u33']}};
  const active=await a.discovery.create(input);
  const profile=await a.people.configure(p.id,{beaconIds:[active.id]});
  const backup=await a.exportPersona(p.id,password);
  await b.importPersona(backup,password);
  assert.equal(b.people.view(p.id).token,profile.token);
  assert.equal(b.people.view(p.id).enabled,false);
  const resumed=await b.resumeBeacon(active.id);
  assert.deepEqual(resumed.semantic,input.semantic);assert.equal(b.people.view(p.id).enabled,false);
  const raw=await openBackup(backup,password);
  raw.presenceIdentity=raw.beacons[0].identity;
  const duplicate=await sealBackup(raw,password),c=await env.open('invalid');
  await assert.rejects(c.importPersona(duplicate,password),{code:'INVALID_BACKUP'});
});

test('world scout requires explicit VIRTUAL participation and never resumes on restart',async t=>{
  const env=await environment(t),a=await env.open();
  const p=await a.createPersona({name:'Test'});
  const {topicId,participation}=beaconInput(a,p.id);
  const input={topicId,participation,personaId:p.id,geoMode:'scout',scout:'_'};
  await assert.rejects(a.discovery.create({...input,participation:{mode:'BOTH'}}),{code:'INVALID_PARTICIPATION'});
  const beacon=await a.discovery.create(input);
  assert.equal(beacon.coverage[0].paths.length,1);
  await a.close();
  const restored=await env.open();
  assert.deepEqual(restored.discovery.list(),[]);
  assert.equal(restored.store.data.beacons[beacon.id].intended,false);
});

test('joining a place publishes an AI presence on its routes, finds people, shares its room and leaves',async t=>{
  const env=await environment(t),a=await env.open('alice'),b=await env.open('bob');
  const alice=await a.createPersona({name:'Alice'}),bob=await b.createPersona({name:'Bob'});
  const coordinate='ozd2.n-il-ta-tel-aviv.sv8';
  await a.transport.start();await b.transport.start();
  assert.equal(a.transport.published.filter(row=>row.topic.startsWith('/oz/geohash/')||row.topic.startsWith('/oz/semantic/')).length,0);
  await assert.rejects(a.people.join(alice.id,'ozd1.27cfae89f3291c82.u33dc'),{code:'INVALID_PLACE_COORDINATE'});
  const placeA=await a.people.join(alice.id,'https://0pz.me/d/'+coordinate),placeB=await b.people.join(bob.id,coordinate);
  assert.equal((await a.people.join(alice.id,coordinate)).id,placeA.id);
  const routes=[placeA.room.route,'/oz/geohash/sv8'];
  const person=await until(()=>b.people.heardAt(bob.id,placeB.id).find(p=>p.current&&p.paths.length===2),'person on the place');
  assert.deepEqual([...person.paths].sort(),[...routes].sort());
  assert.equal(person.event.expression.gender,'gender.ai');assert.deepEqual(person.topics,[]);
  assert.equal(a.people.place(alice.id,placeA.id).status,'published');
  assert.deepEqual([...new Set(a.transport.published.filter(row=>row.payload.startsWith('{"v":"oz-persona-')).map(row=>row.topic))].sort(),[...routes].sort());
  const line=await a.rooms.sendPlace(alice.id,placeA.id,{text:'Shalom'});assert.equal(line.routes,1);
  await until(()=>b.rooms.readPlace(bob.id,placeB.id).lines.length,'place room line');
  assert.equal(a.rooms.readPlace(alice.id,placeA.id).lines[0].own,true);
  await a.rooms.sendPlace(alice.id,placeA.id,{emoji:'🤝',target:'topic'});
  await b.private.sendIntro(bob.id,b.contact(bob.id,person.id),{presentation:'persona',name:'Bob'},'Coffee?');
  await until(()=>a.private.introductions(alice.id).some(r=>r.text==='Coffee?'),'INTRO from a place');
  assert.deepEqual(a.discovery.list(alice.id),[]);
  await a.people.leave(placeA.id);
  await until(()=>b.people.list(bob.id).length===0,'withdrawal from the place');
  assert.deepEqual(a.people.places(alice.id),[]);assert.equal(a.transport.leases.has(placeA.room.route),false);
  const geo=await b.people.join(bob.id,'ozd2.g-il-ta-293397.sv8wr'),geoA=await a.people.join(alice.id,geo.coordinate);
  await until(()=>[[a,alice,geoA],[b,bob,geo]].every(([s,p,place])=>s.people.place(p.id,place.id).status==='published'),'GeoNames place');
  const cellLine=await a.rooms.sendPlace(alice.id,geoA.id,{text:'Hello, cell'});assert.equal(cellLine.routes,1);
  await until(()=>b.rooms.readPlace(bob.id,geo.id).lines.some(l=>l.id===cellLine.id&&l.text==='Hello, cell'),'GeoNames place room line');
  assert.deepEqual(a.transport.published.filter(row=>row.payload.includes('Hello, cell')).map(row=>row.topic),['/oz/geohash/sv8wr']);
  await b.updatePersona(bob.id,{name:'Robert'});
  assert.equal(b.people.place(bob.id,geo.id).status,'inactive');
  await b.deletePersona(bob.id);assert.deepEqual(Object.keys(b.store.data.places),[]);
});

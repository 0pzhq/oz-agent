/** Own-client qualification against production. Uses two temporary Personas; withdraws all test Beacons. */
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {AgentService} from '../src/service.mjs';
import {serve} from '../src/http.mjs';
const root=dirname(dirname(fileURLToPath(import.meta.url)));
const dir=await mkdtemp(join(tmpdir(),'oz-live-api-'));
const report={suite:'OZ-AGENT-003 complete HTTP API live integration',startedAt:new Date().toISOString(),server:'oz001.mooo.com',protocol:'OZ-052',checks:[],limits:['Own Node clients only; native human browser qualification is recorded separately.']};
const nodes=[];let a,b,alice,bob,beaconA,beaconB;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,label,ms=35000){const end=Date.now()+ms;let last;while(Date.now()<end){try{const value=await check();if(value)return value;}catch(e){last=e.message;}await sleep(200);}throw Error('Timed out: '+label+(last?' ('+last+')':''));}
function passed(name,detail){report.checks.push({name,result:'PASS',...(detail?{detail}:{})});console.log('PASS '+name);}
async function open(name){
 const service=await new AgentService({dataDir:join(dir,name),bundleRoot:root,refreshCatalog:false}).open();
 const trace=[];const note=value=>{if(trace.length>=120)trace.shift();trace.push({at:Date.now(),...value});};
 service.on('diagnostic',e=>{note({type:'diagnostic',...e});console.error(name+' '+JSON.stringify(e));});
 service.private.on('event',e=>{note(e);if(e.type==='private.error')console.error(name+' '+JSON.stringify(e));});
 service.transport.on('message',frame=>{if(frame.topic.startsWith('/oz/private/')||frame.topic==='/oz/time/v1/reply')note({type:'wire.receive',topic:frame.topic,bytes:frame.payload.length,generation:frame.generation,connection:frame.connection,current:service.private._messageCurrent(frame)});});
 const publish=service.transport.publish.bind(service.transport);
 service.transport.publish=async(topic,payload,options)=>{const observed=topic.startsWith('/oz/private/');if(observed)note({type:'wire.publish',topic,bytes:Buffer.byteLength(payload)});try{const result=await publish(topic,payload,options);if(observed)note({type:'wire.published',topic,result});return result;}catch(error){if(observed)note({type:'wire.publish-error',topic,code:error.code,message:error.message});throw error;}};
 let subscriptions='';service.transport.on('status',rows=>{const next=JSON.stringify(rows.map(row=>({server:row.id,generation:row.generation,subscriptions:row.subscriptions.filter(s=>s.topic.startsWith('/oz/private/')).map(({topic,qos,granted,status})=>({topic,qos,granted,status}))})));if(next!==subscriptions){subscriptions=next;note({type:'wire.private-subscriptions',servers:JSON.parse(next)});}});
 const consume=service.private._consume.bind(service.private);
 service.private._consume=async(owner,event,recovered,current)=>{
   const endpoint=service.private.mail.get('/oz/private/v1/mail/'+(await import('../src/private-codec.mjs')).digest(Buffer.from(event.to.sign,'hex')));
   const item={type:'private.consume',kind:event.kind,id:event.id,requestId:event.requestId,recovered,owned:!!endpoint&&endpoint.owner===owner&&endpoint.box===event.to.box,originCurrent:event.kind==='intro'?service.discovery.isOriginCurrent(owner,event.to,event.data?.origin):undefined};
   try{const result=await consume(owner,event,recovered,current);note({...item,result});return result;}catch(error){note({...item,error:error.message});throw error;}
 };
 const api=await serve(service,{port:0});const node={name,service,api,trace};nodes.push(node);return node;
}
async function api(node,path,method='GET',data){const r=await fetch(node.api.url+path,{method,headers:{authorization:'Bearer '+node.service.apiToken,...(data!==undefined?{'content-type':'application/json'}:{})},...(data!==undefined?{body:JSON.stringify(data)}:{}),signal:AbortSignal.timeout(40000)});const v=await r.json();if(!r.ok)throw Error(r.status+' '+JSON.stringify(v));return v.result??v;}
const card=name=>({presentation:'persona',name,moods:[],intentions:[],emojis:[]});
try{
 a=await open('alice');b=await open('bob');
 await until(async()=>{const x=await api(a,'/v1/network'),y=await api(b,'/v1/network');return [x,y].every(z=>z.servers.some(s=>s.state==='READY'));},'both admitted');passed('Two real clients admitted through Secure Admission V1');
 const topic=await api(a,'/v1/catalog/topics/'+encodeURIComponent('oz:od:40040103000000000'));assert.equal(topic.hash,'27cfae89f3291c82');passed('Bundled MAINSTREAM canonical Topic resolved');
 const suffix=Date.now().toString(36);alice=await api(a,'/v1/personas','POST',{name:'OZ qualification A '+suffix});bob=await api(b,'/v1/personas','POST',{name:'OZ qualification B '+suffix});
 const input=p=>({personaId:p.id,topicId:topic.id,latitude:0,longitude:0,precision:6,participation:{mode:'VIRTUAL',roles:['connecting'],relevants:[],expression:{name:p.name}}});
 beaconA=await api(a,'/v1/beacons','POST',input(alice));beaconB=await api(b,'/v1/beacons','POST',input(bob));
 const peer=await until(async()=>{const pa=(await api(a,'/v1/peers?personaId='+alice.id)).items.find(p=>p.event.token===beaconB.token&&p.online);const pb=(await api(b,'/v1/peers?personaId='+bob.id)).items.find(p=>p.event.token===beaconA.token&&p.online);return pa&&pb&&pa;},'mutual discovery');passed('Signed Beacons and mutual peer discovery at precision 6');
 const request=await api(a,'/v1/introductions','POST',{personaId:alice.id,peerId:peer.id,card:card(alice.name)});
 // An INTRO is submitted directly to relay custody. An already-connected
 // recipient normally consolidates at the server-advertised interval, which
 // can exceed this test's deadline. Exercise explicit recipient recovery and
 // report it as such; this does not test automatic delivery latency.
 await until(async()=>(await api(a,'/v1/introductions/'+request.id+'?personaId='+alice.id))?.delivery==='in-custody','INTRO relay custody');
 passed('INTRO accepted into relay custody, pending recipient delivery');
 await api(b,'/v1/system/recover','POST',{});
 await until(async()=>(await api(b,'/v1/introductions?personaId='+bob.id)).items.find(r=>r.id===request.id),'incoming INTRO after explicit recovery');
 assert.equal((await api(b,'/v1/conversations?personaId='+bob.id)).items.length,0);passed('INTRO recovered explicitly with no conversation before acceptance',{periodicIntervalMs:b.service.private.policy.get('oz001')?.intervalMs,explicitAction:'recipient POST /v1/system/recover'});
 await api(b,'/v1/introductions/'+request.id+'/accept','POST',{personaId:bob.id,card:card(bob.name)});
 await until(async()=>(await api(a,'/v1/introductions/'+request.id+'?personaId='+alice.id))?.status==='accepted','accepted INTRO');passed('Explicit acceptance creates the private relationship');
 const conversation=(await api(a,'/v1/conversations?personaId='+alice.id)).items.find(x=>x.requestId===request.id);assert(conversation);
 const message=await api(a,'/v1/conversations/'+conversation.id+'/messages','POST',{personaId:alice.id,message:{text:'OZ qualification: encrypted A to B.'}});
 await until(async()=>(await api(b,'/v1/conversations/'+conversation.id+'/messages?personaId='+bob.id)).items.find(m=>m.id===message.id),'message received');
 await until(async()=>(await api(a,'/v1/conversations/'+conversation.id+'/messages?personaId='+alice.id)).items.find(m=>m.id===message.id)?.delivery==='delivered','recipient receipt');passed('Encrypted message and authenticated recipient delivery receipt');
 const reply=await api(b,'/v1/conversations/'+conversation.id+'/messages','POST',{personaId:bob.id,message:{text:'OZ qualification: encrypted B to A.'}});
 await until(async()=>(await api(a,'/v1/conversations/'+conversation.id+'/messages?personaId='+alice.id)).items.find(m=>m.id===reply.id),'reply');
 await until(async()=>(await api(b,'/v1/conversations/'+conversation.id+'/messages?personaId='+bob.id)).items.find(m=>m.id===reply.id)?.delivery==='delivered','reverse recipient receipt');passed('Reverse private message and authenticated recipient receipt');
 const identity=b.service.store.data.installation.publicKey;await b.api.close();await b.service.close();
 const offline=await api(a,'/v1/conversations/'+conversation.id+'/messages','POST',{personaId:alice.id,message:{text:'OZ qualification: offline custody and restart.'}});
 await until(async()=>(await api(a,'/v1/conversations/'+conversation.id+'/messages?personaId='+alice.id)).items.find(m=>m.id===offline.id)?.delivery==='in-custody','custody PUT');passed('Offline recipient message accepted into server custody');
 b=await open('bob');assert.equal(b.service.store.data.installation.publicKey,identity);
 await until(async()=>(await api(b,'/v1/conversations/'+conversation.id+'/messages?personaId='+bob.id)).items.find(m=>m.id===offline.id),'restored custody message',45000);
 passed('Restart preserves identity and automatically recovers the encrypted offline message');
 // CLIENT-082 deposits recovered receipts durably; the continuously-online
 // sender normally collects them at its advertised 300-second interval. Exercise
 // the explicit recovery API to qualify that receipt without shortening policy.
 await api(b,'/v1/system/recover','POST',{});await api(a,'/v1/system/recover','POST',{});
 await until(async()=>(await api(a,'/v1/conversations/'+conversation.id+'/messages?personaId='+alice.id)).items.find(m=>m.id===offline.id)?.delivery==='delivered','restored recipient receipt');passed('Durable recipient receipt recovered through the explicit consolidation API',{periodicIntervalMs:a.service.private.policy.get('oz001')?.intervalMs,explicitAction:'POST /v1/system/recover'});
 assert.equal(a.service.private.status().cleanupPending,0);assert.equal(b.service.private.status().cleanupPending,0);passed('Signed custody cleanup receipts clear recovered records');
 await api(a,'/v1/beacons/'+beaconA.id,'DELETE');
 await until(async()=>(await api(b,'/v1/peers?personaId='+bob.id+'&includeWithdrawn=true')).items.find(p=>p.event.token===beaconA.token)?.withdrawn,'signed withdrawal');passed('Beacon withdrawal reaches the other client');
 report.result='PASS';
}catch(error){report.result='FAIL';report.error={message:error.message,stack:error.stack};report.debug=nodes.filter(n=>!n.service.stopping).map(n=>({name:n.name,network:n.service.transport.status(),private:n.service.private.status(),outboxes:Object.entries(n.service.private.state.owners).map(([personaId,o])=>({personaId,requests:Object.values(o.requests).map(r=>({id:r.id,direction:r.direction,status:r.status,delivery:r.delivery})),outbox:Object.values(o.outbox).map(r=>({id:r.event.id,kind:r.event.kind,delivery:r.delivery,attempts:r.attempts,nextAt:r.nextAt,custodyUntil:r.custodyUntil}))})),trace:n.trace}));console.error(error.stack);console.error(JSON.stringify(report.debug));process.exitCode=1;}
finally{
 for(const node of nodes){if(!node.service.stopping){for(const beacon of node.service.discovery.list())await node.service.discovery.remove(beacon.id).catch(()=>{});await node.service.discovery.tick();await Promise.allSettled([...node.service.discovery.jobs.values()]);}await node.api.close().catch(()=>{});await node.service.close().catch(()=>{});}
 report.finishedAt=new Date().toISOString();await mkdir(join(root,'test-results'),{recursive:true});await writeFile(join(root,'test-results/http-live.json'),JSON.stringify(report,null,2)+'\n');await rm(dir,{recursive:true,force:true});
}

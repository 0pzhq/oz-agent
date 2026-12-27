/** Explicit production test: two own ephemeral peers, random non-retained topic. */
import {Transport,createInstallationIdentity} from '../src/transport.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {writeFile,mkdir} from 'node:fs/promises';
const server={id:'oz001',url:'wss://oz001.mooo.com/mqtt',admission:'https://oz001.mooo.com/admission/v1/challenge'};
const topic='/oz/qualification/agent001/'+randomUUID().replaceAll('-','');
const evidence={at:new Date().toISOString(),server:server.url,origin:'absent (native Node client)',scope:'production MQTT transport only; independent ephemeral installation identities; two own peers; random non-retained test topic',checks:[]};
const a=new Transport({servers:[server],installation:await createInstallationIdentity()});
const b=new Transport({servers:[server],installation:await createInstallationIdentity()});
async function exchange(sender,peer,value){
 let timer,handle;
 const received=new Promise((resolve,reject)=>{
   handle=message=>{
     if(message.topic===topic&&!message.retain&&message.qos===0&&message.payload.toString()===value)resolve();
   };
   timer=setTimeout(()=>reject(Error('Peer message deadline')),12000);
   peer.on('message',handle);
 });
 try{
   const [receipt]=await Promise.all([sender.publishConfirmed(topic,value,{server:server.id}),received]);
   assert.equal(receipt.forwarded,true,'Missing same-session broker echo');
 }finally{clearTimeout(timer);peer.off('message',handle);}
}
async function until(check,label){
 const end=Date.now()+22500;
 while(!check()){
   if(Date.now()>=end)throw Error(label);
   await new Promise(resolve=>setTimeout(resolve,100));
 }
}
try {
 await Promise.all([a.start({timeoutMs:20000}),b.start({timeoutMs:20000})]);evidence.checks.push('Two independently admitted native Node clients connected');
 a.subscribe(topic,{qos:0});b.subscribe(topic,{qos:0});await Promise.all([a.waitForSubscription(topic),b.waitForSubscription(topic)]);evidence.checks.push('Both exact subscriptions acknowledged');
 await exchange(a,b,'A-to-B');await exchange(b,a,'B-to-A');
 evidence.checks.push('Both QoS 0 publications echoed on the originating session and received by the other client');
 await until(()=>[a,b].every(peer=>peer.status()[0].lastVerified>0),'No broker heartbeat');
 evidence.checks.push('Both MQTT sockets returned PINGRESP');
 const before=a.status()[0].generation;
 a.rows[0].session.client.stream.destroy();
 await until(()=>a.status()[0].generation>before&&a.status()[0].state==='READY','Failed to restore connection');
 await a.waitForSubscription(topic,{timeoutMs:12000});
 await exchange(a,b,'after-reconnect');evidence.checks.push('Socket loss triggers fresh admission and restores exact subscription');
 evidence.result='PASS';
} catch(error){evidence.result='BLOCKED_OR_FAILED';evidence.error={code:error.code,message:error.message};}
finally {
 evidence.statuses={a:a.status(),b:b.status()};await Promise.all([a.stop(),b.stop()]);
 await mkdir(new URL('../test-results/',import.meta.url),{recursive:true});await writeFile(new URL('../test-results/transport-live.json',import.meta.url),JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify(evidence,null,2));
}
if(evidence.result!=='PASS')process.exitCode=1;

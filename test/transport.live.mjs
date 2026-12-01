/** Explicit production test: two own ephemeral peers, random non-retained topic. */
import {Transport,createInstallationIdentity} from '../src/transport.mjs';
import {randomUUID} from 'node:crypto';
import {writeFile,mkdir} from 'node:fs/promises';
const server={id:'oz001',url:'wss://oz001.mooo.com/mqtt',admission:'https://oz001.mooo.com/admission/v1/challenge'};
const topic='/oz/qualification/agent001/'+randomUUID().replaceAll('-','');
const evidence={at:new Date().toISOString(),server:server.url,origin:'absent (native Node client)',scope:'production MQTT transport only; independent ephemeral installation identities; two own peers; random non-retained test topic',checks:[]};
const a=new Transport({servers:[server],installation:await createInstallationIdentity()});
const b=new Transport({servers:[server],installation:await createInstallationIdentity()});
function receive(peer,value){return new Promise((resolve,reject)=>{const handle=message=>{if(message.topic===topic&&message.payload.toString()===value){clearTimeout(timer);peer.off('message',handle);resolve();}};const timer=setTimeout(()=>{peer.off('message',handle);reject(Error('Peer message deadline'));},12000);peer.on('message',handle);});}
try {
 await Promise.all([a.start({timeoutMs:20000}),b.start({timeoutMs:20000})]);evidence.checks.push('Two independently admitted native Node clients connected');
 a.subscribe(topic,{qos:0});b.subscribe(topic,{qos:0});await Promise.all([a.waitForSubscription(topic),b.waitForSubscription(topic)]);evidence.checks.push('Both exact subscriptions acknowledged');
 let waiting=receive(b,'A-to-B');await a.publish(topic,'A-to-B');await waiting;
 waiting=receive(a,'B-to-A');await b.publish(topic,'B-to-A');await waiting;evidence.checks.push('Bidirectional QoS 0 publications received');
 waiting=receive(b,'custody');const receipt=await a.publish(topic,'custody',{qos:1});await waiting;evidence.checks.push('QoS 1 PUBACK and peer delivery');
 evidence.qos1Receipt=receipt;
 const before=a.status()[0].generation;
 a.rows[0].session.client.stream.destroy();
 for(let i=0;i<80;i++){await new Promise(r=>setTimeout(r,250));if(a.status()[0].generation>before&&a.status()[0].state==='READY')break;}
 await a.waitForSubscription(topic,{timeoutMs:12000});
 waiting=receive(b,'after-reconnect');await a.publish(topic,'after-reconnect');await waiting;evidence.checks.push('Socket loss triggers fresh admission and restores exact subscription');
 evidence.result='PASS';
} catch(error){evidence.result='BLOCKED_OR_FAILED';evidence.error={code:error.code,message:error.message};}
finally {
 evidence.statuses={a:a.status(),b:b.status()};await Promise.all([a.stop(),b.stop()]);
 await mkdir(new URL('../qualification/',import.meta.url),{recursive:true});await writeFile(new URL('../qualification/transport-live.json',import.meta.url),JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify(evidence,null,2));
}
if(evidence.result!=='PASS')process.exitCode=1;

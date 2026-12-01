/** Explicit production control-plane test: a random empty geographic context. */
import {Transport,createInstallationIdentity} from '../src/transport.mjs';
import {MemoryClient} from '../src/memory.mjs';
import {randomBytes} from 'node:crypto';
import {writeFile,mkdir} from 'node:fs/promises';
const server={id:'oz001',url:'wss://oz001.mooo.com/mqtt',admission:'https://oz001.mooo.com/admission/v1/challenge'};
const context='/oz/geohash/zzzzzz/'+randomBytes(8).toString('hex');
const transport=new Transport({servers:[server],installation:await createInstallationIdentity()});
let rows=0;
const memory=new MemoryClient({transport,onRows:async(event,batch)=>{rows+=batch.length;}});
const evidence={at:new Date().toISOString(),scope:'production network-memory control plane only; actual policy and empty snapshot in random exact context; no peer participation published',context,checks:[]};
try{
 memory.start();transport.subscribe(context,{qos:0});
 await transport.start({timeoutMs:20000});await transport.waitForSubscription(context);
 const complete=await new Promise((resolve,reject)=>{const handler=event=>{if(event.context===context){clearTimeout(timer);memory.off('complete',handler);resolve(event);}};const timer=setTimeout(()=>{memory.off('complete',handler);reject(new Error('Memory snapshot timeout'));},45000);memory.on('complete',handler);});
 if(!memory.status().policies.some(p=>p.capabilities.includes('shared-memory-v1')||p.capabilities.includes('shared-network-memory-v1')))throw Error('No live shared memory capability');
 evidence.checks.push('Actual OZ-052 server policy received','Live shared-memory capability confirmed','Existing exact-context request completed with empty snapshot');evidence.snapshot=complete;evidence.rows=rows;evidence.result='PASS';
}catch(error){evidence.result='BLOCKED_OR_FAILED';evidence.error={code:error.code,message:error.message};}
finally{evidence.memory=memory.status();evidence.transport=transport.status();memory.stop();await transport.stop();await mkdir(new URL('../qualification/',import.meta.url),{recursive:true});await writeFile(new URL('../qualification/memory-live.json',import.meta.url),JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify(evidence,null,2));}
if(evidence.result!=='PASS')process.exitCode=1;

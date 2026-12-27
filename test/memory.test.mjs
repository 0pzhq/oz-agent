import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {MemoryClient} from '../src/memory.mjs';

const context='/oz/geohash/sv8wp/0123456789abcdef';
const wait=()=>new Promise(resolve=>setTimeout(resolve,2));
class FakeTransport extends EventEmitter{
 constructor(){super();this.generation=1;this.connection=Date.now();this.leases=new Map([[context,1]]);this.sent=[];}
 status(){return [{id:'oz001',generation:this.generation,lastConnection:this.connection,state:'READY',subscriptions:[...this.leases.keys()].map(topic=>({topic,status:'acknowledged',owners:['owner']}))}];}
 subscribe(topic){this.leases.set(topic,(this.leases.get(topic)??0)+1);this.emit('status');return()=>{const count=this.leases.get(topic)-1;if(count)this.leases.set(topic,count);else this.leases.delete(topic);this.emit('status');};}
 async waitForSubscription(){}
 async publish(topic,payload,options){this.sent.push({topic,payload:JSON.parse(payload),options});return {status:'broker-acknowledged'};}
 message(packet,{topic=context,retain=false,connection=this.connection}={}){this.emit('message',{server:'oz001',topic,retain,connection,generation:this.generation,payload:Buffer.from(JSON.stringify(packet))});}
}
function packet(part,rows,{complete=false,empty=false,snapshot='snapshot-1'}={}){
 return {v:'oz-memory-1',kind:'OZ_NETWORK_MEMORY',context,snapshot,part,rows,complete,empty};
}
function row(override={}){const at=Date.now()-1000;return {source:context,at,expires:Date.now()+60000,packet:{v:'oz-live-1',kind:'participant',action:'upsert',at,until:at+45000},...override};}

test('unmodified memory controller accepts out-of-order multipart history only after all parts arrive',async()=>{
 const transport=new FakeTransport(),rows=[],memory=new MemoryClient({transport,onRows:async(e,batch)=>rows.push(...batch)});
 try{
  memory.start();transport.message(packet(1,[row()],{complete:true}));await wait();
  assert.equal(memory.status().completed,0);assert.equal(rows.length,1);
  transport.message(packet(0,[row()]));await wait();assert.equal(rows.length,2);assert.equal(memory.status().completed,1);
  transport.message(packet(0,[row()]));await wait();assert.equal(rows.length,2,'completed snapshot cannot replay rows');
 }finally{memory.stop();}
});

test('memory row validation rejects wrong source, expired, mismatched timestamps and withdrawals',async()=>{
 const transport=new FakeTransport(),rows=[],memory=new MemoryClient({transport,onRows:async(e,batch)=>rows.push(...batch)});
 try{
  memory.start();const base=row();
  transport.message(packet(0,[base,row({source:'/other'}),row({expires:Date.now()-1}),{...base,at:base.at-1},{...base,packet:{...base.packet,action:'withdraw'}},{...base,expires:'tomorrow'}],{complete:true}));
  await wait();assert.equal(rows.length,1);assert.equal(memory.status().rejectedRows,5);
 }finally{memory.stop();}
});

test('memory ignores retained and unauthorized historical deliveries',async()=>{
 const transport=new FakeTransport(),rows=[],memory=new MemoryClient({transport,onRows:async(e,batch)=>rows.push(...batch)});
 try{
  memory.start();transport.message(packet(0,[row()],{complete:true}),{retain:true});await wait();assert.equal(rows.length,0);
  transport.message(packet(0,[row()],{complete:true}),{connection:transport.connection-1});await wait();assert.equal(rows.length,0);
  transport.leases.delete(context);transport.emit('status');transport.message(packet(0,[row()],{complete:true}));await wait();assert.equal(rows.length,0);assert.equal(memory.status().contexts,0);
 }finally{memory.stop();}
});

test('memory request uses existing exact topic at QoS 0 after listen-first interval',async()=>{
 const transport=new FakeTransport(),memory=new MemoryClient({transport,onRows:async()=>{},listenMs:5,retries:1});
 try{
  memory.start();await new Promise(resolve=>setTimeout(resolve,20));
  const request=transport.sent.find(call=>call.payload.kind==='OZ_MEMORY_REQUEST');
  assert.deepEqual(request.payload,{v:'oz-memory-1',kind:'OZ_MEMORY_REQUEST',context});
  assert.equal(request.topic,context);assert.equal(request.options.qos,0);
 }finally{memory.stop();}
});

test('actual server policy gates memory capability and uses advertised broadcast interval',async()=>{
 const transport=new FakeTransport(),memory=new MemoryClient({transport,onRows:async()=>{}});
 try{
  memory.start();await wait();const policy=transport.sent.find(call=>call.payload.op==='policy');
  assert.equal(policy.payload.clientProtocol,'OZ-052');assert.equal(policy.options.qos,0);
  transport.message({kind:'oz.time.policy',ok:true,nonce:policy.payload.nonce,interval:300,capabilities:[],protocol:'OZ-052',memoryBroadcastSeconds:23},{topic:'/oz/time/v1/reply'});
  assert.equal(memory.status().policies[0].memoryBroadcastSeconds,23);
  assert.equal(memory.status().states['server-upgrade-required'],1);
  transport.message({kind:'oz.time.policy',ok:true,interval:300,capabilities:['shared-memory-v1'],protocol:'OZ-052',memoryBroadcastSeconds:23},{topic:'/oz/time/v1/reply'});
  assert.equal(memory.status().states.listening,1);
 }finally{memory.stop();}
});

test('connection generation loss cancels incomplete memory scope',async()=>{
 const transport=new FakeTransport(),rows=[],memory=new MemoryClient({transport,onRows:async(event,batch)=>{await wait();if(!event.signal.aborted)rows.push(...batch);}});
 try{
  memory.start();transport.message(packet(1,[row()],{complete:true}));
  transport.generation++;transport.connection++;transport.emit('status');await wait();await wait();
  assert.equal(rows.length,0);assert.equal(memory.status().cancelled,1);
  transport.message(packet(0,[row()],{complete:true,snapshot:'new-generation'}));await wait();await wait();
  assert.equal(rows.length,1);
 }finally{memory.stop();}
});

test('snapshot before policy and a reconnect cannot leak capability evidence across sessions',async()=>{
 const transport=new FakeTransport(),memory=new MemoryClient({transport,onRows:async()=>{}});
 const seen=[];
 memory.on('complete',()=>seen.push('complete'));
 memory.on('policy',()=>seen.push('policy'));
 try{
  memory.start();
  transport.message(packet(0,[],{complete:true,empty:true}));await wait();
  const nonce=transport.sent.find(call=>call.payload.op==='policy').payload.nonce;
  const policy={kind:'oz.time.policy',nonce,ok:true,protocol:'OZ-052',interval:300,capabilities:['shared-network-memory-v1']};
  transport.message(policy,{topic:'/oz/time/v1/reply'});
  assert.deepEqual(seen,['complete','policy']);
  assert.equal(memory.status().policies.length,1);
  transport.generation++;transport.connection++;transport.emit('status');
  assert.deepEqual(memory.status().policies,[]);
  transport.message(policy,{topic:'/oz/time/v1/reply',connection:transport.connection-1});
  assert.deepEqual(memory.status().policies,[]);
 }finally{memory.stop();}
});

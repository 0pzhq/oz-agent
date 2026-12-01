// OZ-052 controller primitives. No application secrets or private payloads are
// included in diagnostic snapshots. All timers and histories are bounded.
export const policy052 = Object.freeze({healthSilenceMs:60000, healthDeadlineMs:6500,
  memoryListenMs:15000, memoryRetries:3, memoryContexts:1024, memoryParts:256,
  peerSilenceMs:90000, peerRetryMs:60000, consolidationMs:300000});

class ControllerRegistry {
  constructor(){this.sources=new Map();this.epoch=Date.now();}
  register(name,purpose,read){this.sources.set(name,{purpose,read});return()=>this.sources.delete(name);}
  snapshot(){return {version:'OZ-052',epoch:this.epoch,at:Date.now(),controllers:[...this.sources].map(([name,s])=>{
    try{return {name,purpose:s.purpose,...s.read()};}catch{return {name,purpose:s.purpose,state:'unavailable'};}
  })};}
}
export const controllers052=new ControllerRegistry();
if(typeof window!=='undefined')Object.defineProperty(window,'OZControllers',{value:{snapshot:()=>controllers052.snapshot()},configurable:true});

// A publish/subscription rejection is an operation outcome. Ring 0 retires a
// connection only for authentication, an actual socket/generation failure, or
// its independently owned RX-silence check. Unknown errors on a connected socket
// remain visible without cancelling unrelated application controllers.
export function transportFailureEvidence052(error,client){
  const command=error?.packet?.cmd;
  if(['puback','pubrec','pubrel','pubcomp','suback','unsuback'].includes(command))return false;
  if(['connack','disconnect'].includes(command))return true;
  if(!client?.connected||client.stream?.destroyed||client.stream?.writableEnded)return true;
  return ['ECONNRESET','ECONNREFUSED','ETIMEDOUT','EPIPE','ENETUNREACH','EHOSTUNREACH'].includes(error?.code);
}

// Every MQTT packet, including PINGRESP and SUBACK, is passive health evidence.
// A probe exists only for a connected socket with a full minute of RX silence.
export async function validateSilence052(connection){
  const session=connection.session,client=session?.client;
  if(!client?.connected||session.probing)return;
  const now=Date.now(),last=connection.diag.lastRx??connection.diag.lastConnection??now;
  if(now-last<policy052.healthSilenceMs){connection.diag.healthState='passive';return;}
  session.probing=true;connection.diag.healthState='probing';connection.diag.healthProbes=(connection.diag.healthProbes??0)+1;
  try{
    await new Promise((resolve,reject)=>{
      let finished=false;
      const finish=error=>{
        if(finished)return;
        finished=true;clearTimeout(timer);client.removeListener('packetreceive',received);
        session.abort.signal.removeEventListener('abort',cancel);
        error?reject(error):resolve();
      };
      const received=()=>finish(),cancel=()=>finish(Error('Connection generation changed'));
      const timer=setTimeout(()=>finish(Error('MQTT silence probe deadline')),policy052.healthDeadlineMs);
      client.on('packetreceive',received);session.abort.signal.addEventListener('abort',cancel,{once:true});
      // The broker may deliver useful traffic before its PUBACK. Keep the
      // native probe outstanding until its own ACK; any RX satisfies health.
      if(!session.healthPublishPending){
        session.healthPublishPending=true;
        try{client.publish('/oz/health/v1/'+connection.clientId,'1',{qos:1,retain:false},()=>{session.healthPublishPending=false;});}
        catch{session.healthPublishPending=false;}
      }
    });
    if(connection.session===session){connection.diag.healthState='passive';connection.diag.lastVerified=Date.now();connection.reconcile();}
  }catch{
    if(connection.session===session&&Date.now()-(connection.diag.lastRx??last)>=policy052.healthSilenceMs){
      connection.diag.healthState='failed';connection.lost(session,'MQTT silence probe expired');
    }
  }finally{session.probing=false;}
}

// The public HTTPS inventory is shared by all broker controllers in this
// execution context. A connection/reconnection activates discovery.
let manifestRequest052, manifest052, manifestRefreshAt052=0;
export async function loadBrokerManifest052(load){
  if(manifestRequest052)return manifestRequest052;
  if(Date.now()<manifestRefreshAt052)return manifest052;
  manifestRequest052=load(AbortSignal.timeout(5000)).then(result=>{
    manifest052=result;manifestRefreshAt052=Date.now()+300000;return result;
  },()=>{manifestRefreshAt052=Date.now()+30000;return manifest052;}).finally(()=>{manifestRequest052=undefined;});
  return manifestRequest052;
}

// Native acknowledgements may arrive after their application deadlines. Keep
// their MQTT identifiers owned by the native layer while bounding pending work.
export const nativeCapacity052=client=>Object.keys(client.outgoing??{}).length<64;

// The failed filter owns its retry. A missing acknowledgement cannot starve
// another filter, and focus/heartbeat reconciliation cannot bypass backoff.
export async function reconcileSubscriptions052(connection,deadline){
  const session=connection.session,client=session?.client;
  if(!client?.connected)return;
  if(session.busy){session.dirty=true;return;}
  session.busy=true;
  try{
    for(const topic of new Set([...connection.actual.keys(),...connection.desired.keys()])){
      const owners=connection.desired.get(topic),qos=owners?Math.max(...[...owners.values()].map(row=>row.qos)):null;
      const actual=connection.actual.get(topic),failed=connection.failed.get(topic);
      if(qos===null&&!actual||qos!==null&&actual?.requested===qos){connection.failed.delete(topic);continue;}
      if(failed?.qos===qos&&failed.at>Date.now())continue;
      connection.state('RESTORING');
      let rejected=false;
      try{
        if(!nativeCapacity052(client))throw Error('Native acknowledgement capacity reached');
        // A timeout leaves the remote result unknown. A later lease release
        // must unsubscribe even if the original SUBACK was lost.
        connection.actual.set(topic,{});
        if(qos===null){
          await deadline(done=>client.unsubscribe(topic,done),10000,[session.abort.signal]);
          if(connection.session!==session)return;
          connection.actual.delete(topic);
        }else{
          const grants=await deadline(done=>client.subscribe(topic,{qos},(error,rows)=>{
            if(error?.packet?.granted?.some(grant=>grant>=128))done(null,[]);
            else done(error,rows);
          }),10000,[session.abort.signal]);
          if(connection.session!==session)return;
          if(!grants?.length||!Number.isInteger(grants[0].qos)||grants[0].qos!==qos){rejected=true;throw Error('SUBACK rejected');}
          connection.actual.set(topic,{requested:qos,grant:grants[0].qos});
        }
        connection.failed.delete(topic);
      }catch{
        if(connection.session!==session||session.abort.signal.aborted)return;
        const attempts=failed?.qos===qos?Math.min(6,failed.attempts+1):1;
        const delay=Math.min(300000,10000*2**(attempts-1))*(0.8+Math.random()*0.4);
        connection.failed.set(topic,{qos,at:Date.now()+delay,rejected,attempts});
        connection.diag.subscriptionErrors=(connection.diag.subscriptionErrors??0)+1;
        connection.diag.lastOperationError=rejected?'SUBACK rejected':'Subscription acknowledgement pending';
      }
    }
    if(connection.session===session&&connection.diag.state!=='READY')connection.state('READY');
  }finally{
    session.busy=false;
    if(connection.session===session){
      clearTimeout(connection.subscriptionRetry);
      let next=Infinity;
      for(const [topic,retry] of connection.failed){
        if(!connection.actual.has(topic)&&!connection.desired.has(topic)){connection.failed.delete(topic);continue;}
        next=Math.min(next,retry.at);
      }
      if(next!==Infinity)connection.subscriptionRetry=setTimeout(()=>connection.reconcile(),Math.max(1,next-Date.now()));
      if(session.dirty){session.dirty=false;queueMicrotask(()=>connection.reconcile());}
    }
  }
}

const livePrefixes052=['{"v":"oz-live-1"','{"v":"oz-spot-1"'].map(value=>new TextEncoder().encode(value));
const memoryContext=topic=>/^\/oz\/geohash\/[0-9bcdefghjkmnpqrstuvwxyz]{3,6}(?:\/[a-f0-9]{16})?$/.test(topic)||/^oz:spot:[a-f0-9]{32}$/.test(topic);
const connected=row=>['CONNECTED','RESTORING','READY'].includes(row.state);
export class NetworkMemoryController052 extends EventTarget {
  constructor(transport,{listenMs=policy052.memoryListenMs,retries=policy052.memoryRetries}={}){
    super();this.transport=transport;this.listenMs=listenMs;this.retries=retries;
    this.contexts=new Map();this.receivers=new Set();this.policies=new Map();this.queuedBytes=0;
    this.counters={requests:0,broadcasts:0,completed:0,empty:0,cancelled:0,timedOut:0};
    this.status=()=>this.reconcile();this.message=e=>void this.receive(e.detail);
    transport.addEventListener('status',this.status);transport.addEventListener('message',this.message);
    controllers052.register('network-memory','Shared listen-first acquisition per broker, generation and subscribed context',()=>this.snapshot());
  }
  onRows(handler){this.receivers.add(handler);return()=>this.receivers.delete(handler);}
  serverPolicy(server,generation,capabilities,seconds){
    const policy={generation,supported:capabilities.includes('shared-memory-v1')||capabilities.includes('shared-network-memory-v1'),listenMs:Number.isInteger(seconds)&&seconds>=1&&seconds<=3600?seconds*1000:this.listenMs};
    const old=this.policies.get(server);
    if(old?.generation===generation&&old.supported===policy.supported&&old.listenMs===policy.listenMs)return;
    this.policies.set(server,policy);
    for(const row of this.contexts.values())if(row.server===server&&row.generation===generation){
      row.listenMs=policy.listenMs;
      if(!policy.supported){clearTimeout(row.timer);row.state='server-upgrade-required';}
      else if(row.state==='server-upgrade-required'){
        row.state='listening';this.schedule(row,Math.max(1,row.initialUntil-Date.now()));
      }else if(row.state==='awaiting'||row.state==='receiving'){
        this.schedule(row,Math.max(1,row.waitStarted+row.listenMs-Date.now()),false);
      }
    }
  }
  snapshot(){const states={};for(const row of this.contexts.values())states[row.state]=(states[row.state]??0)+1;
    return {state:'listening',contexts:this.contexts.size,states,listenMs:this.listenMs,intervalsMs:[...new Set([...this.contexts.values()].map(row=>row.listenMs))],queuedBytes:this.queuedBytes,retries:this.retries,...this.counters};}
  reconcile(){
    const wanted=new Map();
    for(const broker of this.transport.status())if(connected(broker))for(const sub of broker.subscriptions??[]){
      if(sub.status!=='acknowledged'||!memoryContext(sub.topic))continue;
      const key=JSON.stringify([broker.id,sub.topic]);
      wanted.set(key,{server:broker.id,context:sub.topic,connection:broker.lastConnection,generation:JSON.stringify([broker.generation??0,broker.lastConnection]),owners:new Set(sub.owners??[])});
    }
    for(const [key,row] of this.contexts){
      const scope=wanted.get(key);
      // A newly authorised owner can use an in-flight snapshot from the
      // beginning. After rows have been consumed, that owner needs a full one.
      const joined=scope&&[...scope.owners].some(owner=>!row.owners.has(owner));
      if(scope?.generation!==row.generation||joined&&(row.received||row.state==='complete'||row.state==='timed-out')){
        clearTimeout(row.timer);row.abort.abort();this.contexts.delete(key);this.counters.cancelled++;
      }else if(scope)row.owners=scope.owners;
    }
    for(const [key,scope] of wanted)if(!this.contexts.has(key)&&this.contexts.size<policy052.memoryContexts){
      const policy=this.policies.get(scope.server),applicable=policy?.generation===scope.generation;
      const row={...scope,key,state:'listening',initialUntil:Date.now()+this.listenMs,attempts:0,abort:new AbortController(),parts:new Set(),pendingParts:new Set(),snapshot:'',nextPart:0,highWater:0,completePart:null,queue:Promise.resolve(),queued:0,listenMs:applicable?policy.listenMs:this.listenMs};
      this.contexts.set(key,row);
      if(applicable&&!policy.supported)row.state='server-upgrade-required';else this.schedule(row,this.listenMs);
    }
  }
  schedule(row,delay,restart=true){
    clearTimeout(row.timer);
    const now=Date.now();
    if(restart)row.waitStarted=now;
    row.timer=setTimeout(()=>void this.request(row),Math.max(1,row.initialUntil-now,delay));
  }
  async request(row){
    if(this.contexts.get(row.key)!==row||row.abort.signal.aborted||['complete','server-upgrade-required','timed-out'].includes(row.state))return;
    if(row.requesting){row.checkAfterSubmit=true;return;}
    if(row.attempts>=this.retries){row.state='timed-out';this.counters.timedOut++;return;}
    row.state='requesting';row.requesting=true;row.attempts++;this.counters.requests++;
    try{await this.transport.publish({server:row.server,topic:row.context,qos:0,timeout:4000,signal:row.abort.signal,
      payload:JSON.stringify({v:'oz-memory-1',kind:'OZ_MEMORY_REQUEST',context:row.context})});
    }catch{}finally{row.requesting=false;}
    if(this.contexts.get(row.key)===row&&!row.abort.signal.aborted){
      if(row.state==='requesting'){
        row.state='awaiting';this.schedule(row,row.listenMs+250+Math.random()*500);
      }else if(row.checkAfterSubmit&&row.state==='receiving')this.schedule(row,row.listenMs);
    }
    row.checkAfterSubmit=false;
  }
  async receive(event){
    if(event.retain||!memoryContext(event.topic)||!event.payload?.length||event.payload.length>2*1024*1024)return;
    const key=JSON.stringify([event.server,event.topic]),row=this.contexts.get(key);
    if(!row||row.state==='complete'||row.state==='server-upgrade-required'||row.queued>=16)return;
    // Server frames start with this version. Skip decoding ordinary signed
    // participation whenever its leading version is already known.
    if(livePrefixes052.some(prefix=>prefix.every((byte,index)=>event.payload[index]===byte)))return;
    const bytes=event.payload.byteLength??event.payload.length;
    if(this.queuedBytes+bytes>8*1024*1024)return;
    let packet;try{packet=JSON.parse(new TextDecoder().decode(event.payload));}catch{return;}
    if(packet?.v!=='oz-memory-1'||packet.kind!=='OZ_NETWORK_MEMORY'||packet.context!==event.topic||typeof packet.snapshot!=='string'||packet.snapshot.length>128||!packet.snapshot||!Number.isSafeInteger(packet.part)||packet.part<0||!Array.isArray(packet.rows)||packet.rows.length>256||typeof packet.complete!=='boolean'||typeof packet.empty!=='boolean'||packet.empty&&(packet.rows.length!==0||!packet.complete))return;
    if(row.snapshot!==packet.snapshot){
      row.snapshot=packet.snapshot;row.parts.clear();row.pendingParts.clear();row.completePart=null;row.nextPart=0;row.rowCount=0;row.empty=false;
    }
    if(packet.part<row.nextPart||packet.part-row.nextPart>=policy052.memoryParts||row.parts.has(packet.part)||row.pendingParts.has(packet.part))return;
    if(Number.isInteger(packet.interval)&&packet.interval>=1&&packet.interval<=3600)row.listenMs=packet.interval*1000;
    row.pendingParts.add(packet.part);row.queued++;this.queuedBytes+=bytes;
    const snapshot=packet.snapshot,active=()=>!row.abort.signal.aborted&&row.snapshot===snapshot&&row.state!=='server-upgrade-required';
    const receipt={...event,connection:row.connection,signal:row.abort.signal};
    row.queue=row.queue.then(async()=>{
      if(!active())return;
      row.received=true;
      for(const handler of this.receivers){if(!active())return;await handler(receipt,packet.rows,{snapshot,part:packet.part,complete:packet.complete});}
      if(!active())return;
      row.parts.add(packet.part);row.rowCount+=packet.rows.length;this.counters.broadcasts++;
      while(row.parts.delete(row.nextPart))row.nextPart++;
      if(packet.complete){row.completePart=packet.part;row.empty=packet.empty;}
      if(row.completePart!==null&&row.nextPart===row.completePart+1&&row.empty===(row.rowCount===0)){
        row.state='complete';clearTimeout(row.timer);this.counters.completed++;if(row.empty)this.counters.empty++;
        this.dispatchEvent(new CustomEvent('complete',{detail:{server:row.server,context:row.context,snapshot,empty:row.empty}}));
      }else if(row.nextPart>row.highWater){
        row.highWater=row.nextPart;
        if(row.state!=='timed-out'){row.state='receiving';this.schedule(row,row.listenMs+250);}
      }
    }).catch(()=>{/* An unprocessed part remains outstanding under the existing deadline. */}).finally(()=>{
      if(row.snapshot===snapshot)row.pendingParts.delete(packet.part);row.queued--;this.queuedBytes-=bytes;
    });
    return row.queue;
  }
  stop(){this.transport.removeEventListener('status',this.status);this.transport.removeEventListener('message',this.message);for(const row of this.contexts.values()){clearTimeout(row.timer);row.abort.abort();}this.contexts.clear();}
}

// Each actual demand owns one correlated task. Equivalent requests share work;
// completion, cancellation and deadlines release all pending controller state.
export class DemandController052 {
  constructor(name,purpose,{limit=64,deadlineMs=12000}={}){this.name=name;this.limit=limit;this.deadlineMs=deadlineMs;this.pending=new Map();this.totals={activated:0,coalesced:0,completed:0,failed:0,cancelled:0};controllers052.register(name,purpose,()=>({state:this.pending.size?'active':'idle',active:this.pending.size,...this.totals}));}
  run(key,work,{signal,deadlineMs=this.deadlineMs}={}){
    if(signal?.aborted)return Promise.reject(Error('Workflow cancelled'));
    const prior=this.pending.get(key);if(prior){this.totals.coalesced++;return this.claim(prior,signal);}
    if(this.pending.size>=this.limit)return Promise.reject(Error('Workflow capacity reached'));
    const abort=new AbortController(),row={abort,state:'active',claims:new Set(),settled:false};this.totals.activated++;
    row.promise=new Promise((resolve,reject)=>{
      const finish=(error,value)=>{if(row.settled)return;row.settled=true;clearTimeout(timer);abort.signal.removeEventListener('abort',stopped);error?reject(error):resolve(value);};
      const timer=setTimeout(()=>abort.abort(Error('Workflow deadline')),deadlineMs);
      const stopped=()=>finish(abort.signal.reason??Error('Workflow cancelled'));
      abort.signal.addEventListener('abort',stopped,{once:true});
      Promise.resolve().then(()=>{abort.signal.throwIfAborted();return work(abort.signal);}).then(value=>finish(null,value),error=>finish(error));
    }).then(value=>{this.totals.completed++;return value;},error=>{abort.signal.aborted?this.totals.cancelled++:this.totals.failed++;throw error;}).finally(()=>{if(this.pending.get(key)===row)this.pending.delete(key);});
    this.pending.set(key,row);return this.claim(row,signal);
  }
  claim(row,signal){
    const owner={};row.claims.add(owner);
    return new Promise((resolve,reject)=>{
      let done=false;
      const finish=(error,value)=>{if(done)return;done=true;signal?.removeEventListener('abort',cancel);row.claims.delete(owner);if(!row.settled&&!row.claims.size)row.abort.abort(Error('Workflow has no remaining demand'));error?reject(error):resolve(value);};
      const cancel=()=>finish(signal.reason??Error('Workflow cancelled'));
      signal?.addEventListener('abort',cancel,{once:true});
      row.promise.then(value=>finish(null,value),error=>finish(error));
      if(signal?.aborted)cancel();
    });
  }
  cancel(key){this.pending.get(key)?.abort.abort();}
}

export const introController052=new DemandController052('introduction','Demand-owned scoped addressing, encryption, private custody and Introduction lifecycle',{deadlineMs:30000});
export const reachabilityController052=new DemandController052('peer-reachability','Authorized shared LAST HEARD plus active interaction demand',{deadlineMs:6500});

/* OZ resource 060 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Duplex} from 'node:stream';
import {mqtt} from '../src/vendor/runtime-deps.mjs';
import {webcrypto,randomBytes} from 'node:crypto';
import {Transport,prepareAdmission,createInstallationIdentity,proxyForUrl} from '../src/transport.mjs';

const server={id:'test',url:'wss://broker.example/mqtt',admission:'https://broker.example/admission/v1/challenge'};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,timeout=2500){
  const deadline=Date.now()+timeout;
  while(!check()){
    if(Date.now()>=deadline)assert.fail('Timed out waiting for transport');
    await wait(5);
  }
}
const challenge=overrides=>new Response(JSON.stringify({version:'oz-admission-v1',audience:server.url,nonce:randomBytes(32).toString('base64url'),...overrides}),{headers:{'content-type':'application/json','date':new Date().toUTCString()}});

class FakeClient extends EventEmitter {
  constructor(harness,options){super();this.harness=harness;this.options=options;this.connected=false;this.outgoing={};this.stream={};this.subscriptions=new Map();this.calls=[];}
  connect(){queueMicrotask(()=>{this.connected=true;this.emit('packetreceive',{cmd:'connack'});this.emit('connect');});}
  subscribe(filters,{qos},callback){
    const topics=[filters].flat();
    this.calls.push(['subscribe',filters,qos]);
    if(topics.some(topic=>this.harness.hangSubscribe.has(topic))){this.hung=callback;return;}
    queueMicrotask(()=>{
      this.emit('packetreceive',{cmd:'suback'});
      const grants=topics.map(topic=>{
        if(this.harness.reject.has(topic))return {topic,qos:128};
        this.subscriptions.set(topic,qos);return {topic,qos};
      });
      if(grants.some(grant=>grant.qos===128)){
        const packet={cmd:'suback',granted:grants.map(grant=>grant.qos)};
        // Like MQTT.js, return the requested QoS in the second argument on error.
        callback(Object.assign(new Error('SUBACK rejected'),{packet}),topics.map(topic=>({topic,qos})),packet);
      }else callback(null,grants);
    });
  }
  unsubscribe(filters,callback){
    this.calls.push(['unsubscribe',filters]);
    for(const topic of [filters].flat())this.subscriptions.delete(topic);
    queueMicrotask(()=>{this.emit('packetreceive',{cmd:'unsuback'});callback();});
  }
  sendPing(){
    this.calls.push(['ping']);
    queueMicrotask(()=>this.emit('packetreceive',{cmd:this.harness.noPong?'publish':'pingresp'}));
  }
  publish(topic,payload,options,callback){
    this.calls.push(['publish',topic,Buffer.from(payload).toString(),options]);
    if(this.harness.hangPublish)return;
    this.harness.onPublish?.(this,topic,payload);
    queueMicrotask(()=>{
      if(this.harness.publishError){callback(Object.assign(new Error('Rejected'),{packet:{cmd:'puback'}}));return;}
      if(options.qos)this.emit('packetreceive',{cmd:'puback'});callback();
    });
  }
  end(force,options,callback){this.connected=false;if(typeof options==='function')callback=options;queueMicrotask(()=>{this.emit('close');callback?.();});}
  drop(){this.connected=false;this.emit('close');}
}
async function harness(extra={}) {
  const state={clients:[],fetches:[],reject:new Set(),hangSubscribe:new Set(),hangPublish:false,publishError:false};
  const installation=await createInstallationIdentity();
  const transport=new Transport({servers:[server],installation,random:()=>0,operationTimeoutMs:30,
    retryBaseMs:10,retryMaxMs:20,subscriptionRetryBaseMs:100,
    connectImpl:(url,options)=>{const client=new FakeClient(state,options);state.clients.push(client);return client;},
    fetchImpl:async(url,options)=>{state.fetches.push({url,options});return challenge();},...extra});
  return {transport,state,installation};
}

test('admission signature uses exact OZ-CLIENT V1 bytes and persistent key',async()=>{
  const installation=await createInstallationIdentity();
  const nonce=randomBytes(32).toString('base64url');let request;
  const credentials=await prepareAdmission({server,installation,clientId:'oz-test',signal:AbortSignal.timeout(1000),fetchImpl:async(url,options)=>{request={url,options};return challenge({nonce});}});
  assert.equal(credentials.username,'oz-admission-v1');
  assert.equal(request.options.method,'POST');assert.equal(request.options.redirect,'error');
  assert.equal(request.options.headers,undefined,'Node admission must not spoof a browser Origin');
  const proof=JSON.parse(credentials.password);
  assert.equal(proof.publicKey,installation.publicKey);assert.equal(proof.nonce,nonce);
  const publicKey=await webcrypto.subtle.importKey('raw',Buffer.from(proof.publicKey,'base64url'),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  assert.equal(await webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},publicKey,Buffer.from(proof.signature,'base64url'),new TextEncoder().encode(['oz-admission-v1',server.url,nonce,'oz-test',proof.publicKey].join('\n'))),true);
  assert.equal(await webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},publicKey,Buffer.from(proof.signature,'base64url'),new TextEncoder().encode(['oz-admission-v1',server.url,nonce,'other-id',proof.publicKey].join('\n'))),false);
});

test('admission fails closed for audience, version, nonce, body and identity mismatch',async()=>{
  const installation=await createInstallationIdentity();
  for(const overrides of [{audience:'wss://other.example/mqtt'},{nonce:'invalid'},{version:'oz-admission-v2'}])
    await assert.rejects(prepareAdmission({server,installation,clientId:'test',fetchImpl:async()=>challenge(overrides)}));
  await assert.rejects(prepareAdmission({server,installation,clientId:'test',fetchImpl:async()=>new Response('x'.repeat(1100),{headers:{'content-type':'application/json'}})}),{code:'ADMISSION_RESPONSE'});
  await assert.rejects(prepareAdmission({server,installation:{...installation,publicKey:'wrong'},clientId:'test',fetchImpl:async()=>challenge()}),{code:'INSTALLATION_KEY_INVALID'});
});

test('admission preserves Retry-After without exposing response body',async()=>{
  const installation=await createInstallationIdentity();
  await assert.rejects(prepareAdmission({server,installation,clientId:'test',fetchImpl:async()=>new Response('secret',{status:429,headers:{'retry-after':'17'}})}),error=>error.code==='ADMISSION_HTTP_429'&&error.retryAfter===17000&&!error.message.includes('secret'));
});

test('exact subscription leases refcount and adapt requested QoS after SUBACK',async()=>{
  const {transport,state}=await harness();
  try{
    const release0=transport.subscribe('/oz/test',{qos:0});
    const release1=transport.subscribe('/oz/test',{qos:1});
    await transport.start();await transport.waitForSubscription('/oz/test');
    assert.equal(transport.status()[0].subscriptions[0].granted,1);
    release1();await wait(2);await transport.waitForSubscription('/oz/test');
    assert.equal(transport.status()[0].subscriptions[0].granted,0);
    assert.equal(state.clients[0].subscriptions.has('/oz/test'),true);
    release0();release0();await until(()=>!state.clients[0].subscriptions.has('/oz/test'));
    assert.equal(state.clients[0].subscriptions.has('/oz/test'),false);
    assert.equal(state.clients[0].calls.filter(row=>row[0]==='unsubscribe').length,1);
  }finally{await transport.stop();}
});

test('reconnect obtains fresh challenge, preserves installation key, restores leases',async()=>{
  const {transport,state}=await harness();
  try{
    transport.subscribe('/oz/test');await transport.start();await transport.waitForSubscription('/oz/test');
    const first=JSON.parse(state.clients[0].options.password);
    state.clients[0].drop();
    for(let i=0;i<40&&state.clients.length<2;i++)await wait(5);
    await transport.waitForSubscription('/oz/test');
    assert.equal(state.clients.length,2);assert.equal(state.fetches.length,2);
    const second=JSON.parse(state.clients[1].options.password);
    assert.notEqual(first.nonce,second.nonce);assert.equal(first.publicKey,second.publicKey);
    assert.equal(state.clients[1].options.reconnectPeriod,0);assert.equal(state.clients[1].options.resubscribe,false);
    assert.equal(state.clients[1].options.queueQoSZero,false);assert.equal(state.clients[1].options.keepalive,30);
    assert.equal(transport.status()[0].generation,2);
  }finally{await transport.stop();}
});

test('failed subscription does not retire transport or block another topic',async()=>{
  const {transport,state}=await harness();
  try{
    state.reject.add('/oz/reject');transport.subscribe('/oz/reject');transport.subscribe('/oz/valid');
    await transport.start();await transport.waitForSubscription('/oz/valid');
    assert.equal(state.clients.length,1);assert.equal(transport.status()[0].state,'RESTORING');
    assert.equal(transport.status()[0].subscriptions.find(s=>s.topic==='/oz/reject').status,'rejected');
    state.clients[0].emit('error',Object.assign(new Error('SUBACK rejected'),{packet:{cmd:'suback'}}));
    await wait(2);assert.equal(state.clients.length,1);assert.equal(state.clients[0].connected,true);
  }finally{await transport.stop();}
});

test('lease released after lost SUBACK still sends unsubscribe',async()=>{
  const {transport,state}=await harness();
  try{
    state.hangSubscribe.add('/oz/lost');const release=transport.subscribe('/oz/lost');
    await transport.start();await wait(40);release();await until(()=>state.clients[0].calls.some(row=>row[0]==='unsubscribe'));
    assert.ok(state.clients[0].calls.some(row=>row[0]==='unsubscribe'&&row[1]==='/oz/lost'));
    assert.equal(state.clients[0].connected,true);
  }finally{await transport.stop();}
});

test('canceled SUBACK wait immediately releases timer and status listener without releasing owned lease',async()=>{
  const {transport,state}=await harness({operationTimeoutMs:1000});
  try{
    state.hangSubscribe.add('/oz/wait');transport.subscribe('/oz/wait',{qos:1});await transport.start();
    const listeners=transport.listenerCount('status'),abort=new AbortController();
    const pending=transport.waitForSubscription('/oz/wait',{server:'test',timeoutMs:10000,signal:abort.signal});
    assert.equal(transport.listenerCount('status'),listeners+1);
    const reason=Error('Private owner stopped');abort.abort(reason);await assert.rejects(pending,error=>error===reason);
    assert.equal(transport.listenerCount('status'),listeners);
    assert.ok(transport.status()[0].subscriptions.some(sub=>sub.topic==='/oz/wait'));
    await assert.rejects(transport.waitForSubscription('/oz/wait',{signal:abort.signal}),error=>error===reason);
    await assert.rejects(transport.waitForSubscription('/oz/wait',{timeoutMs:0}),{code:'INVALID_TIMEOUT'});
    assert.equal(transport.listenerCount('status'),listeners);
  }finally{await transport.stop();}
});

test('publication receipt distinguishes QoS 0 sent from QoS 1 broker custody',async()=>{
  const {transport,state}=await harness();
  try{
    await transport.start();
    assert.deepEqual(await transport.publish('/oz/test','hello'),{server:'test',status:'sent',qos:0});
    assert.deepEqual(await transport.publish('/oz/test','hello',{qos:1}),{server:'test',status:'broker-acknowledged',qos:1});
    await assert.rejects(transport.publish('/oz/test','hello',{retain:true}),{code:'RETAIN_FORBIDDEN'});
    state.publishError=true;await assert.rejects(transport.publish('/oz/test','hello',{qos:1}));
    assert.equal(state.clients[0].connected,true);assert.equal(state.clients.length,1);
  }finally{await transport.stop();}
});

test('in-flight publication aborts on generation change and is not silently queued',async()=>{
  const {transport,state}=await harness();
  try{
    await transport.start();state.hangPublish=true;
    const sent=transport.publish('/oz/test','test',{qos:1});
    state.clients[0].drop();await assert.rejects(sent,{code:'CONNECTION_CHANGED'});
    await assert.rejects(transport.publish('/oz/test','test'),{code:'NETWORK_UNAVAILABLE'});
  }finally{await transport.stop();}
});

test('only PINGRESP on the current connection confirms a bounded MQTT heartbeat',async()=>{
  let clock=100000;const {transport,state}=await harness({now:()=>clock,healthSilenceMs:60000,healthDeadlineMs:30});
  try{
    await transport.start();const row=transport.rows[0];
    clock+=59999;await transport._health(row);assert.equal(row.diag.healthProbes,0);
    clock+=2;await transport._health(row);assert.equal(row.diag.healthProbes,1);
    assert.equal(row.diag.healthState,'passive');assert.equal(state.clients.length,1);
    assert.deepEqual(state.clients[0].calls,[['ping']]);
    assert.equal(state.clients[0].listenerCount('packetreceive'),1);
    clock+=60001;state.noPong=true;await transport._health(row);
    assert.equal(row.diag.state,'RECONNECTING');assert.equal(row.diag.failureCode,'MQTT_SILENCE');
    assert.equal(state.clients[0].listenerCount('packetreceive'),1);
  }finally{await transport.stop();}
});

test('bounded public API rejects wildcard routes and malformed configuration',async()=>{
  const {transport}=await harness();
  assert.throws(()=>transport.subscribe('/oz/geohash/#'),{code:'INVALID_TOPIC'});
  assert.throws(()=>transport.subscribe('/oz/geohash/+/hash'),{code:'INVALID_TOPIC'});
  assert.throws(()=>transport.subscribe('/oz/test',{qos:2}),{code:'INVALID_QOS'});
  assert.throws(()=>transport.subscribe('/oz/test',{server:'unknown'}),{code:'UNKNOWN_SERVER'});
  assert.throws(()=>new Transport({servers:[{...server,url:'ws://broker.example/mqtt'}]}),{code:'INVALID_SERVER'});
  assert.throws(()=>new Transport({servers:[server,server]}),{code:'INVALID_SERVERS'});
});

test('proxy configuration honors HTTPS_PROXY and explicit NO_PROXY scopes',()=>{
  const env={HTTPS_PROXY:'http://proxy.example:8080',NO_PROXY:'localhost,.internal.example,broker.example:443'};
  assert.equal(proxyForUrl('wss://public.example/mqtt',env),'http://proxy.example:8080/');
  assert.equal(proxyForUrl('wss://broker.example/mqtt',env),null);
  assert.equal(proxyForUrl('wss://node.internal.example/mqtt',env),null);
  assert.equal(proxyForUrl('wss://broker.example:8443/mqtt',env),'http://proxy.example:8080/');
  assert.equal(proxyForUrl('wss://public.example/mqtt',{...env,NO_PROXY:'*'}),null);
  assert.throws(()=>proxyForUrl('wss://public.example/mqtt',{HTTPS_PROXY:'socks5://proxy.example:1080'}),{code:'INVALID_PROXY'});
});

test('only validated, noncached HTTPS challenges on the configured URL supply clock samples',async()=>{
  const samples=[],installation=await createInstallationIdentity();
  async function run({url=server.admission,cache='no-store, max-age=0',age='0',nonce}={}){
    const response=challenge(nonce?{nonce}:{});
    Object.defineProperty(response,'url',{value:url});
    response.headers.set('cache-control',cache);response.headers.set('age',age);
    return prepareAdmission({server,installation,clientId:'test',fetchImpl:async()=>response,
      now:()=>1700000000000,clock:{observe:sample=>samples.push(sample)}});
  }
  await run({url:'https://other.example/'});
  await run({cache:'public'});
  await run({age:'1'});
  await assert.rejects(run({nonce:'invalid'}),{code:'ADMISSION_RESPONSE'});
  assert.equal(samples.length,0);
  const credentials=await run();
  assert.equal(samples.length,1);
  const [sample]=samples;
  assert.equal(sample.source,server.admission);
  assert.equal(sample.utc,credentials.serverSeconds*1000);
  assert.equal(sample.wallStarted,1700000000000);
  assert.equal(sample.wallFinished,sample.wallStarted);
  assert.ok(sample.finished>=sample.started);
});

test('stop during installation initialization cannot start an abandoned transport',async()=>{
  const {transport,state}=await harness();
  const opening=transport.start();
  await transport.stop();
  await assert.rejects(opening,{code:'TRANSPORT_STOPPED'});
  assert.equal(state.fetches.length,0);
  assert.equal(transport.running,false);
});

test('route restoration and removals are paced in priority batches of 48',async()=>{
  const {transport,state}=await harness();
  try{
    const releases=Array.from({length:54},(_,index)=>transport.subscribe('/oz/test/'+index));
    releases.push(transport.subscribe('/oz/geohash/u33dc'));
    const start=performance.now();
    await transport.start();
    await transport.waitForSubscription('/oz/test/53',{timeoutMs:3000});
    const client=state.clients[0];
    assert.deepEqual(client.calls.map(call=>call[1].length),[48,7]);
    assert.equal(client.calls[0][1][0],'/oz/geohash/u33dc');
    assert.ok(performance.now()-start>=475,'48 filters carry 480 ms of pacing debt');
    assert.equal(transport.status()[0].state,'READY');
    for(const release of releases)release();
    await until(()=>!client.subscriptions.size);
    assert.deepEqual(client.calls.slice(2).map(call=>[call[0],call[1].length]),[['unsubscribe',48],['unsubscribe',7]]);
  }finally{await transport.stop();}
});

test('mixed SUBACK preserves both neighboring grants and retries only the rejected filter',async()=>{
  const {transport,state}=await harness({subscriptionRetryBaseMs:500});
  try{
    state.reject.add('/oz/b');
    for(const topic of ['/oz/a','/oz/b','/oz/c'])transport.subscribe(topic);
    await transport.start();
    await until(()=>transport.status()[0].subscriptions[1].status==='rejected');
    assert.deepEqual(transport.status()[0].subscriptions.map(row=>row.status),['acknowledged','rejected','acknowledged']);
    state.reject.clear();
    await transport.waitForSubscription('/oz/b',{timeoutMs:2500});
    assert.equal(transport.status()[0].state,'READY');
    assert.deepEqual(state.clients[0].calls.map(row=>row[1]),[['/oz/a','/oz/b','/oz/c'],'/oz/b']);
  }finally{await transport.stop();}
});

test('a late grant cannot revive released filters or cross a reconnect generation',async()=>{
  const {transport,state}=await harness({operationTimeoutMs:1500});
  try{
    state.hangSubscribe.add('/oz/delayed');
    const release=transport.subscribe('/oz/delayed');
    transport.subscribe('/oz/remaining');
    await transport.start();
    const old=state.clients[0];
    await until(()=>old.hung);
    old.drop();release();
    await transport.waitForSubscription('/oz/remaining',{timeoutMs:1500});
    old.hung(null,[{topic:'/oz/delayed',qos:0},{topic:'/oz/remaining',qos:0}]);
    await wait(5);
    assert.equal(state.clients.length,2);
    assert.deepEqual(transport.status()[0].subscriptions.map(row=>row.topic),['/oz/remaining']);
    assert.deepEqual([...transport.rows[0].actual.keys()],['/oz/remaining']);
    assert.deepEqual([...state.clients[1].subscriptions.keys()],['/oz/remaining']);
  }finally{await transport.stop();}
});

test('rapid CONNACK losses keep the backoff streak until a minute of stable restoration',async()=>{
  const {transport,state}=await harness({retryBaseMs:40,retryMaxMs:400});
  try{
    await transport.start();state.clients[0].drop();
    assert.equal(transport.status()[0].backoff,30);
    await until(()=>state.clients.length===2&&transport.status()[0].state==='READY');
    state.clients[1].drop();
    assert.equal(transport.status()[0].backoff,60);
    await until(()=>state.clients.length===3&&transport.status()[0].state==='READY');
    transport.rows[0].session.readyAt-=60001;
    state.clients[2].drop();
    assert.equal(transport.status()[0].backoff,30);
  }finally{await transport.stop();}
});

test('optional HELLO leases yield to required routes at capacity and outstanding owners remain intact',async()=>{
  const {transport}=await harness();
  const released=[];
  const spare=transport.subscribe('/oz/hello/geohash/u33dc',{optional:()=>released.push('hello')});
  for(let i=0;i<8191;i++)transport.subscribe('/oz/required/'+i);
  assert.equal(transport.availableLeases(),1);
  assert.throws(()=>transport.subscribe('/oz/spare',{optional:()=>{}}),{code:'SUBSCRIPTION_LIMIT'});
  const required=transport.subscribe('/oz/required/last');
  spare();
  assert.deepEqual(released,['hello']);
  assert.equal(transport.availableLeases(),0);
  assert.throws(()=>transport.subscribe('/oz/overflow'),{code:'SUBSCRIPTION_LIMIT'});
  required();assert.equal(transport.availableLeases(),1);
  await transport.stop();
});

test('forwarding requires an exact live non-retained echo and releases temporary withdrawal leases',async()=>{
  const {transport,state}=await harness({operationTimeoutMs:500});
  const topic='/oz/geohash/u33dc/hash';
  try{
    await transport.start();
    state.onPublish=(client,path,payload)=>{
      assert.ok(client.subscriptions.has(path),'SUBACK must precede publication');
      client.emit('message',path,payload,{qos:0,retain:true});
      client.emit('message',path,Buffer.from('other bytes'),{qos:0});
      client.emit('message',path+'/other',payload,{qos:0});
    };
    const missing=await transport.publishConfirmed(topic,'first',{echoTimeoutMs:20});
    assert.equal(missing.status,'sent');assert.equal(missing.forwarded,false);
    assert.equal(transport.status()[0].subscriptions.length,0);
    await until(()=>!state.clients[0].subscriptions.size);
    state.onPublish=(client,path,payload)=>client.emit('message',path,payload,{qos:0});
    const sent=await transport.publishConfirmed(topic,'second');
    assert.deepEqual(sent,{server:'test',status:'sent',qos:0,forwarded:true});
    assert.equal(transport.status()[0].subscriptions.length,0);
    assert.equal(transport.rows[0].session.echoes.size,0);
  }finally{await transport.stop();}
});

test('concurrent forwarding checks keep the original subscription and fail on connection loss',async()=>{
  const {transport,state}=await harness({operationTimeoutMs:500});
  const topic='/oz/geohash/u33dc/hash';
  try{
    transport.subscribe(topic);
    await transport.start();await transport.waitForSubscription(topic);
    const client=state.clients[0];
    const first=transport.publishConfirmed(topic,'first');
    const second=transport.publishConfirmed(topic,'second');
    client.emit('message',topic,Buffer.from('second'),{qos:0});
    assert.equal((await second).forwarded,true);
    assert.equal(transport.status()[0].subscriptions[0].owners.length,1);
    assert.equal(transport.rows[0].session.echoes.size,1);
    client.drop();
    await assert.rejects(first,{code:'CONNECTION_CHANGED'});
  }finally{await transport.stop();}
});

test('shipped MQTT.js parses a partial SUBACK and PINGRESP and rejects elevated ingress',async()=>{
  const frames=[];
  let socket,written=0;
  const {transport}=await harness({subscriptionRetryBaseMs:60000,connectImpl:(_url,options)=>{
    socket=new Duplex({read(){},write(bytes,_encoding,done){written+=bytes.length;done();}});
    const client=new mqtt.MqttClient(()=>socket,options);
    client.on('packetsend',packet=>{
      frames.push(packet.cmd);
      if(packet.cmd==='connect')socket.push(Buffer.from([0x20,2,0,0]));
      if(packet.cmd==='subscribe')
        socket.push(Buffer.from([0x90,5,packet.messageId>>8,packet.messageId,0,128,0]));
      if(packet.cmd==='pingreq')socket.push(Buffer.from([0xd0,0]));
      if(packet.cmd==='disconnect')socket.push(null);
    });
    return client;
  }});
  let delivered=0;
  try{
    transport.on('message',()=>delivered++);
    for(const topic of ['a','b','c'])transport.subscribe(topic);
    await transport.start();await transport.waitForSubscription('c',{timeoutMs:1500});
    assert.deepEqual(transport.status()[0].subscriptions.map(s=>s.status),['acknowledged','rejected','acknowledged']);
    const row=transport.rows[0];
    row.diag.lastConnection-=12000;
    await transport._health(row);
    assert.ok(row.diag.lastVerified>0);
    assert.deepEqual(frames,['connect','subscribe','pingreq']);
    // QoS 1 PUBLISH on topic "a", granted only QoS 0.
    const before=written;
    socket.push(Buffer.from([0x32,6,0,1,97,0,1,33]));
    await until(()=>row.diag.failureCode==='MQTT_QOS_VIOLATION');
    assert.equal(delivered,0);
    // MQTT.js emits packetsend before it attempts to write to the stream.
    assert.ok(socket.destroyed);
    assert.equal(written,before,'no PUBACK bytes reached the broker');
  }finally{await transport.stop();}
});

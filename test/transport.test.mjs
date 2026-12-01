import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {webcrypto,randomBytes} from 'node:crypto';
import {Transport,prepareAdmission,createInstallationIdentity,proxyForUrl} from '../src/transport.mjs';

const server={id:'test',url:'wss://broker.example/mqtt',admission:'https://broker.example/admission/v1/challenge'};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const challenge=overrides=>new Response(JSON.stringify({version:'oz-admission-v1',audience:server.url,nonce:randomBytes(32).toString('base64url'),...overrides}),{headers:{'content-type':'application/json','date':new Date().toUTCString()}});

class FakeClient extends EventEmitter {
  constructor(harness,options){super();this.harness=harness;this.options=options;this.connected=false;this.outgoing={};this.stream={};this.subscriptions=new Map();this.calls=[];}
  connect(){queueMicrotask(()=>{this.connected=true;this.emit('packetreceive',{cmd:'connack'});this.emit('connect');});}
  subscribe(topic,{qos},callback){
    this.calls.push(['subscribe',topic,qos]);
    if(this.harness.hangSubscribe.has(topic))return;
    queueMicrotask(()=>{
      this.emit('packetreceive',{cmd:'suback'});
      if(this.harness.reject.has(topic)){callback(null,[{topic,qos:128}]);return;}
      this.subscriptions.set(topic,qos);callback(null,[{topic,qos}]);
    });
  }
  unsubscribe(topic,callback){this.calls.push(['unsubscribe',topic]);this.subscriptions.delete(topic);queueMicrotask(()=>{this.emit('packetreceive',{cmd:'unsuback'});callback();});}
  publish(topic,payload,options,callback){
    this.calls.push(['publish',topic,Buffer.from(payload).toString(),options]);
    if(this.harness.hangPublish)return;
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
    release0();release0();await wait(2);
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
    assert.equal(state.clients.length,1);assert.equal(transport.status()[0].state,'READY');
    assert.equal(transport.status()[0].subscriptions.find(s=>s.topic==='/oz/reject').status,'rejected');
    state.clients[0].emit('error',Object.assign(new Error('SUBACK rejected'),{packet:{cmd:'suback'}}));
    await wait(2);assert.equal(state.clients.length,1);assert.equal(state.clients[0].connected,true);
  }finally{await transport.stop();}
});

test('lease released after lost SUBACK still sends unsubscribe',async()=>{
  const {transport,state}=await harness();
  try{
    state.hangSubscribe.add('/oz/lost');const release=transport.subscribe('/oz/lost');
    await transport.start();await wait(40);release();await wait(5);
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

test('RX silence uses a bounded QoS 1 health transaction; ordinary traffic avoids it',async()=>{
  let clock=100000;const {transport,state}=await harness({now:()=>clock,healthSilenceMs:60000,healthDeadlineMs:30});
  try{
    await transport.start();const row=transport.rows[0];
    clock+=59999;await transport._health(row);assert.equal(row.diag.healthProbes,0);
    clock+=2;await transport._health(row);assert.equal(row.diag.healthProbes,1);
    assert.equal(row.diag.healthState,'passive');assert.equal(state.clients.length,1);
    assert.ok(state.clients[0].calls.some(call=>call[0]==='publish'&&call[1].startsWith('/oz/health/v1/')&&call[3].qos===1));
    clock+=60001;state.hangPublish=true;await transport._health(row);
    assert.equal(row.diag.state,'RECONNECTING');assert.equal(row.diag.failureCode,'MQTT_SILENCE');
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

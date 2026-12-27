/**
 * Native OZ-052 transport. One admitted MQTT session per broker. Current
 * leases survive reconnects, while SUBACK and heartbeat evidence do not.
 */
import {EventEmitter} from 'node:events';
import {webcrypto, randomUUID} from 'node:crypto';
import {mqtt,HttpsProxyAgent} from './vendor/runtime-deps.mjs';
import {request as httpsRequest} from 'node:https';
import {Readable} from 'node:stream';
import {setTimeout as sleep} from 'node:timers/promises';

const ADMISSION = 'oz-admission-v1';
const CURVE = {name:'ECDSA',namedCurve:'P-256'};
const SIGN = {name:'ECDSA',hash:'SHA-256'};
const encoder = new TextEncoder();
const b64 = bytes => Buffer.from(bytes).toString('base64url');
const CONNECTED = new Set(['CONNECTED','RESTORING','READY']);
const MAX_PACKET = (2 << 20) - 4096;
const MAX_LEASES = 8192;
const FILTER_BATCH = 48;
const MS_PER_FILTER = 60000 / 6000; // half the broker's default per-IP allowance
const STABLE_SESSION_MS = 60000;
const errorWith = (message,code) => Object.assign(new Error(message),{code});
// Honor the host's standard proxy configuration. Never manufacture an Origin
// header or bypass a configured proxy to work around server/access restrictions.
export function proxyForUrl(url,env=process.env) {
  const parsed=new URL(url),host=parsed.hostname.toLowerCase(),port=parsed.port||'443';
  const noProxy=env.no_proxy??env.NO_PROXY??'';
  for(const entry of noProxy.split(/[\s,]+/).filter(Boolean)){
    if(entry==='*')return null;
    const item=entry.toLowerCase();
    const colon=item.lastIndexOf(':');
    const withPort=colon>0&&/^\d+$/.test(item.slice(colon+1));
    const domain=withPort?item.slice(0,colon):item;
    if(withPort&&item.slice(colon+1)!==port)continue;
    if(domain[0]==='.'&&host.endsWith(domain)||domain.startsWith('*.')&&host.endsWith(domain.slice(1))||host===domain)return null;
  }
  const proxy=env.https_proxy??env.HTTPS_PROXY??env.http_proxy??env.HTTP_PROXY??env.all_proxy??env.ALL_PROXY;
  if(!proxy)return null;
  const configured=new URL(proxy);
  if(!['http:','https:'].includes(configured.protocol))throw errorWith('HTTPS proxy must use http or https','INVALID_PROXY');
  return configured.href;
}
// Reuse a warm HTTPS tunnel while sampling the clock. Opening a fresh CONNECT
// tunnel on every retry can exceed the clock's maximum RTT on every sample.
export function healthRequest(signal) {
  let proxy,agent;
  signal.addEventListener('abort',()=>agent?.destroy(),{once:true});
  return async (url,options)=>{
    signal.throwIfAborted();
    const next=proxyForUrl(url);
    if(next!==proxy){
      agent?.destroy();
      proxy=next;
      agent=proxy?new HttpsProxyAgent(proxy,{keepAlive:true,maxSockets:1,timeout:10000}):null;
    }
    return agent?proxyRequest(url,options,agent):fetch(url,options);
  };
}
async function requestAdmission(url,options) {
  const proxy=proxyForUrl(url);
  if(!proxy)return fetch(url,options);
  return proxyRequest(url,options,new HttpsProxyAgent(proxy));
}
function proxyRequest(url,options,agent) {
  return new Promise((resolve,reject)=>{
    const request=httpsRequest(url,{method:options.method??'GET',agent,signal:options.signal,headers:{'cache-control':'no-cache'}},response=>{
      if(!agent.keepAlive)response.once('close',()=>agent.destroy());
      try{
        const headers=new Headers();
        for(const [key,value] of Object.entries(response.headers))if(value!==undefined)
          headers.set(key,Array.isArray(value)?value.join(', '):String(value));
        // https.request does not follow redirects. Preserve the actual HTTPS
        // source on its Response so the same clock checks apply behind a proxy.
        const result=new Response(Readable.toWeb(response),{status:response.statusCode,headers});
        Object.defineProperty(result,'url',{value:url});
        resolve(result);
      }catch(error){response.destroy();agent.destroy();reject(error);}
    });
    request.once('error',error=>{agent.destroy();reject(error);});request.end();
  });
}

export async function createInstallationIdentity() {
  const keys = await webcrypto.subtle.generateKey(CURVE,true,['sign','verify']);
  return {
    privateKeyJwk:await webcrypto.subtle.exportKey('jwk',keys.privateKey),
    publicKey:b64(await webcrypto.subtle.exportKey('raw',keys.publicKey)),
  };
}

function validateServer(server) {
  if(!server || typeof server.id!=='string' || !/^[a-zA-Z0-9-]{1,64}$/.test(server.id))
    throw errorWith('Each server needs a unique id','INVALID_SERVER');
  let url,admission;
  try {
    url=new URL(server.url);
    admission=new URL(server.admission ?? '/admission/v1/challenge',server.url);
    if(!server.admission)admission.protocol='https:';
  } catch {throw errorWith('Invalid server URL','INVALID_SERVER');}
  if(url.protocol!=='wss:' || url.username || url.password || url.search || url.hash || !url.pathname ||
     admission.protocol!=='https:' || admission.username || admission.password || admission.hash)
    throw errorWith('OZ requires a WSS broker and HTTPS admission URL without embedded credentials','INVALID_SERVER');
  return {...server,url:url.href,admission:admission.href};
}

async function importInstallation(installation) {
  if(!installation?.privateKeyJwk || !installation?.publicKey)
    throw errorWith('Persistent installation identity is required','INSTALLATION_KEY_REQUIRED');
  const jwk=installation.privateKeyJwk;
  if(jwk.kty!=='EC' || jwk.crv!=='P-256' || !jwk.d || !jwk.x || !jwk.y)
    throw errorWith('Invalid installation identity','INSTALLATION_KEY_INVALID');
  const publicKey=b64(Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x,'base64url'),Buffer.from(jwk.y,'base64url')]));
  if(publicKey!==installation.publicKey)
    throw errorWith('Installation public and private keys do not match','INSTALLATION_KEY_INVALID');
  const privateKey=await webcrypto.subtle.importKey('jwk',jwk,CURVE,false,['sign']);
  return {publicKey,privateKey};
}

function retryAfter(response,now) {
  const value=response.headers.get('retry-after');
  const ms=value && (/^\d+$/.test(value)?Number(value)*1000:Date.parse(value)-now);
  return Number.isFinite(ms)?Math.max(0,Math.min(2147400000,ms)):0;
}

async function readChallenge(response) {
  if(response.headers.get('content-type')?.split(';')[0].trim()!=='application/json' || !response.body)
    throw errorWith('Invalid admission response','ADMISSION_RESPONSE');
  const reader=response.body.getReader();
  const chunks=[];let length=0;
  try {
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      length+=value.length;
      if(length>1024){await reader.cancel();throw errorWith('Invalid admission response','ADMISSION_RESPONSE');}
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,length)));
  } catch(error) {
    if(error.code==='ADMISSION_RESPONSE')throw error;
    throw errorWith('Invalid admission response','ADMISSION_RESPONSE');
  } finally {reader.releaseLock();}
}

/** Single-use credentials; obtain a new challenge for every MQTT CONNECT. */
export async function prepareAdmission({server,installation,clientId,signal,fetchImpl=requestAdmission,now=Date.now,clock}) {
  const config=validateServer(server);
  const keys=installation?.privateKey?installation:await importInstallation(installation);
  signal?.throwIfAborted();
  const started=performance.now(),wallStarted=now();
  const response=await fetchImpl(config.admission,{
    method:'POST',redirect:'error',cache:'no-store',credentials:'omit',signal,
  });
  if(!response.ok){
    await response.body?.cancel().catch(()=>{});
    const error=errorWith(`Admission service returned HTTP ${response.status}`,`ADMISSION_HTTP_${response.status}`);
    error.httpStatus=response.status;
    error.retryAfter=[429,503].includes(response.status)?retryAfter(response,now()):0;
    throw error;
  }
  const challenge=await readChallenge(response);
  if(challenge?.audience!==config.url || typeof challenge.nonce!=='string' ||
     !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(challenge.nonce))
    throw errorWith('Invalid admission audience or nonce','ADMISSION_RESPONSE');
  if(challenge.version!==ADMISSION){
    const error=errorWith('Client update required','CLIENT_UPDATE_REQUIRED');
    error.updateRequired=true;throw error;
  }
  signal?.throwIfAborted();
  const date=response.headers.get('date'),utc=Date.parse(date);
  if(clock && response.url===config.admission && !response.redirected &&
     Number.isFinite(utc) && new Date(utc).toUTCString()===date &&
     /(?:^|,)\s*no-store\s*(?:,|$)/i.test(response.headers.get('cache-control')??'') &&
     [null,'0'].includes(response.headers.get('age'))){
    clock.observe({utc,started,wallStarted,finished:performance.now(),wallFinished:now(),source:config.admission});
  }
  const material=encoder.encode([ADMISSION,config.url,challenge.nonce,clientId,keys.publicKey].join('\n'));
  const signature=b64(await webcrypto.subtle.sign(SIGN,keys.privateKey,material));
  signal?.throwIfAborted();
  return {
    username:ADMISSION,
    password:JSON.stringify({nonce:challenge.nonce,publicKey:keys.publicKey,signature}),
    serverSeconds:Number.isFinite(utc)?Math.floor(utc/1000):undefined,
  };
}

function deadline(register,timeoutMs,signal) {
  return new Promise((resolve,reject)=>{
    let finished=false;
    const finish=(error,value)=>{
      if(finished)return;finished=true;clearTimeout(timer);signal?.removeEventListener('abort',aborted);
      error?reject(error):resolve(value);
    };
    const aborted=()=>finish(errorWith('Connection generation changed','CONNECTION_CHANGED'));
    const timer=setTimeout(()=>finish(errorWith('MQTT operation timed out','MQTT_TIMEOUT')),timeoutMs);
    if(signal?.aborted){aborted();return;}
    signal?.addEventListener('abort',aborted,{once:true});
    try{register(finish);}catch(error){finish(error);}
  });
}

function validateTopic(topic) {
  if(typeof topic!=='string' || !topic || Buffer.byteLength(topic)>65535 || /[\u0000+#]/.test(topic))
    throw errorWith('An exact MQTT topic is required','INVALID_TOPIC');
}
function validateQos(qos) {if(qos!==0 && qos!==1)throw errorWith('Unsupported MQTT QoS, expected 0 or 1','INVALID_QOS');}
const capacity=client=>Object.keys(client.outgoing ?? {}).length<64;
function failureEvidence(error,client) {
  const cmd=error?.packet?.cmd;
  if(['puback','pubrec','pubrel','pubcomp','suback','unsuback'].includes(cmd))return false;
  if(['connack','disconnect'].includes(cmd))return true;
  if(!client.connected || client.stream?.destroyed || client.stream?.writableEnded)return true;
  return ['ECONNRESET','ECONNREFUSED','ETIMEDOUT','EPIPE','ENETUNREACH','EHOSTUNREACH'].includes(error?.code);
}

export class Transport extends EventEmitter {
  constructor({servers,installation,connectImpl=mqtt.connect,fetchImpl=requestAdmission,now=Date.now,random=Math.random,clock,
    admissionTimeoutMs=12000,connectTimeoutMs=10000,operationTimeoutMs=10000,
    retryBaseMs=2000,retryMaxMs=60000,subscriptionRetryBaseMs=10000,
    healthSilenceMs=10000,healthDeadlineMs=6500}={}) {
    super();
    if(!Array.isArray(servers)||!servers.length||servers.length>16)throw errorWith('Configure one to sixteen OZ servers','INVALID_SERVERS');
    const configs=servers.map(validateServer);
    if(new Set(configs.map(x=>x.id)).size!==configs.length)throw errorWith('Server ids must be unique','INVALID_SERVERS');
    this.options={admissionTimeoutMs,connectTimeoutMs,operationTimeoutMs,retryBaseMs,retryMaxMs,subscriptionRetryBaseMs,healthSilenceMs,healthDeadlineMs};
    for(const [key,value] of Object.entries(this.options))if(!Number.isFinite(value)||value<1||value>2147400000)throw errorWith(`Invalid ${key}`,'INVALID_OPTION');
    this.installation=installation;this.connectImpl=connectImpl;this.fetchImpl=fetchImpl;this.now=now;this.random=random;
    this.running=false;this.lifecycle=0;this.clock=clock;this.leases=new Map();this.optional=new Set();this.nextLease=0;this.initialization=null;
    this.rows=configs.map(config=>({config,clientId:'oz-'+randomUUID(),session:null,retry:null,subscriptionRetry:null,
      failures:0,pending:0,desired:new Map(),actual:new Map(),failed:new Map(),nextFilterAt:0,diag:{id:config.id,endpoint:config.url,state:'STOPPED',
        generation:0,reconnects:0,backoff:0,rx:0,tx:0,lastError:null,healthState:'passive',healthProbes:0}}));
  }
  status(){
    return this.rows.map(row=>({...row.diag,subscriptions:[...row.desired].map(([topic,{qos,leases}])=>({
      topic,qos,granted:row.actual.get(topic)?.grant,owners:[...leases].map(lease=>lease.owner),
      status:row.actual.get(topic)?.requested===qos?'acknowledged':row.failed.get(topic)?.rejected?'rejected':'pending',
    }))}));
  }
  _notify(){
    clearTimeout(this.statusTimer);this.statusTimer=null;this.lastReport=performance.now();
    if(this.listenerCount('status'))this.emit('status',this.status());
  }
  _routesChanged(){
    if(this.statusTimer)return;
    const wait=100-(performance.now()-(this.lastReport??-Infinity));
    if(wait<=0)this._notify();
    else{this.statusTimer=setTimeout(()=>this._notify(),wait);this.statusTimer.unref?.();}
  }
  _state(row,state){if(row.diag.state!==state){row.diag.state=state;this._notify();}}
  _connected(row){return !!row.session?.client?.connected && CONNECTED.has(row.diag.state);}
  async start({timeoutMs=15000}={}) {
    if(!Number.isFinite(timeoutMs)||timeoutMs<=0)throw errorWith('Invalid startup timeout','INVALID_TIMEOUT');
    const lifecycle=this.lifecycle;
    if(!this.initialization)this.initialization=importInstallation(this.installation).then(keys=>(this.keys=keys));
    await this.initialization;
    if(lifecycle!==this.lifecycle)throw errorWith('Transport stopped','TRANSPORT_STOPPED');
    if(!this.running){
      this.running=true;
      for(const row of this.rows){row.failures=0;void this._connect(row);}
      this.healthTimer=setInterval(()=>{for(const row of this.rows)void this._health(row);},Math.min(5000,this.options.healthSilenceMs));
      this.healthTimer.unref?.();
    }
    if(this.rows.some(row=>this._connected(row)))return this.status();
    return new Promise((resolve,reject)=>{
      const check=()=>{
        if(this.rows.some(row=>this._connected(row)))finish();
        else if(!this.running)finish(errorWith('Transport stopped','TRANSPORT_STOPPED'));
        else if(this.rows.every(row=>row.diag.state==='UPDATE_REQUIRED'))finish(errorWith('Client update required','CLIENT_UPDATE_REQUIRED'));
      };
      const finish=error=>{clearTimeout(timer);this.off('status',check);error?reject(error):resolve(this.status());};
      const timer=setTimeout(()=>finish(errorWith('No OZ server connected before startup deadline; automatic recovery remains active','NETWORK_UNAVAILABLE')),timeoutMs);
      this.on('status',check);check();
    });
  }
  async stop(){
    this.lifecycle++;this.running=false;clearInterval(this.healthTimer);this.healthTimer=null;
    const endings=[];
    for(const row of this.rows){
      clearTimeout(row.retry);clearTimeout(row.subscriptionRetry);row.retry=row.subscriptionRetry=null;
      const session=row.session;row.session=null;row.actual.clear();row.failed.clear();
      session?.abort.abort();
      if(session?.client){endings.push(new Promise(resolve=>{
        const timer=setTimeout(()=>{try{session.client.end(true);}catch{}session.proxyAgent?.destroy();resolve();},1000);
        try{session.client.end(false,{},()=>{clearTimeout(timer);session.proxyAgent?.destroy();resolve();});}catch{clearTimeout(timer);session.proxyAgent?.destroy();resolve();}
      }));}
      row.diag.backoff=0;row.diag.state='STOPPED';row.diag.phase='stopped';
    }
    this._notify();await Promise.all(endings);
  }
  async _connect(row){
    if(!this.running || row.session)return;
    clearTimeout(row.retry);row.retry=null;
    const session={abort:new AbortController(),client:null,busy:false,dirty:false,probing:false,echoes:new Set()};
    row.session=session;row.actual.clear();row.failed.clear();row.diag.generation++;
    row.diag.backoff=0;row.diag.phase='admission';this._state(row,'CONNECTING');
    try{
      const signal=AbortSignal.any([session.abort.signal,AbortSignal.timeout(this.options.admissionTimeoutMs)]);
      const admission=await prepareAdmission({server:row.config,installation:this.keys,clientId:row.clientId,signal,fetchImpl:this.fetchImpl,now:this.now,clock:this.clock});
      if(row.session!==session || !this.running)return;
      row.diag.serverSeconds=admission.serverSeconds;row.diag.phase='mqtt-connect';
      const proxy=proxyForUrl(row.config.url);
      if(proxy)session.proxyAgent=new HttpsProxyAgent(proxy);
      const client=session.client=this.connectImpl(row.config.url,{
        username:admission.username,password:admission.password,clientId:row.clientId,
        protocolVersion:4,clean:true,manualConnect:true,keepalive:30,timerVariant:'native',
        connectTimeout:this.options.connectTimeoutMs,reconnectPeriod:0,resubscribe:false,
        queueQoSZero:false,wsOptions:{perMessageDeflate:false,...(session.proxyAgent?{agent:session.proxyAgent}:{})},
      });
      const current=()=>row.session===session && this.running;
      client.on('error',error=>{
        if(!current())return;
        if(failureEvidence(error,client))this._lost(row,session,errorWith('MQTT transport failed',String(error.code||'MQTT_TRANSPORT')));
        else {row.diag.operationErrors=(row.diag.operationErrors??0)+1;row.diag.lastOperationError='MQTT operation rejected';this._notify();}
      });
      client.on('close',()=>{if(current())this._lost(row,session,errorWith('MQTT connection closed','MQTT_CLOSED'));});
      client.on('connect',()=>{
        if(!current())return;
        row.diag.lastConnection=Math.max(this.now(),(row.diag.lastConnection??0)+1);row.diag.lastRx=this.now();row.diag.lastError=null;
        row.diag.lastVerified=0;
        row.diag.failureCode=null;row.diag.failureStage=null;row.diag.phase='connected';row.diag.healthState='passive';
        this._state(row,'CONNECTED');void this._reconcile(row);
      });
      for(const [event,field] of [['packetreceive','rx'],['packetsend','tx']])client.on(event,packet=>{
        if(!current())return;
        if(field==='rx'&&packet?.cmd==='publish'&&packet.qos>(row.actual.get(packet.topic)?.grant??row.desired.get(packet.topic)?.qos??0)){
          this._lost(row,session,errorWith('Incoming publication exceeded the subscription grant','MQTT_QOS_VIOLATION'));
          return;
        }
        row.diag[field]++;row.diag[field==='rx'?'lastRx':'lastTx']=this.now();
      });
      client.on('message',(topic,payload,packet={})=>{
        if(!current() || payload.length>MAX_PACKET)return;
        if(this.statusTimer)this._notify(); // never let ingress overtake its grant
        if(!current() || !this._granted(row,topic) || packet.qos>row.actual.get(topic).grant)return;
        if(!packet.retain && packet.qos===0)
          for(const echo of session.echoes)if(echo.topic===topic && echo.bytes.equals(payload))echo.resolve();
        this.emit('message',{server:row.config.id,topic,payload,retain:!!packet.retain,qos:packet.qos??0,connection:row.diag.lastConnection,generation:row.diag.generation});
      });
      client.connect();
    }catch(error){if(row.session===session)this._lost(row,session,error);}
  }
  _lost(row,session,error){
    if(row.session!==session)return;
    row.session=null;session.abort.abort();row.actual.clear();row.failed.clear();
    clearTimeout(row.subscriptionRetry);row.subscriptionRetry=null;
    try{session.client?.end(true);}catch{}
    session.proxyAgent?.destroy();
    row.diag.lastError=error.httpStatus?`Admission service returned HTTP ${error.httpStatus}`:
      error.updateRequired?'Client update required':row.diag.phase==='admission'?'Admission unavailable':error.code==='MQTT_SILENCE'?'MQTT silence probe expired':'MQTT connection unavailable';
    row.diag.failureCode=error.code ?? (row.diag.phase==='admission'?'ADMISSION_UNAVAILABLE':'MQTT_TRANSPORT');
    row.diag.failureStage=row.diag.phase;
    if(!this.running){this._state(row,'STOPPED');return;}
    if(error.updateRequired){this._state(row,'UPDATE_REQUIRED');return;}
    // A CONNACK followed by a failed restoration is still a failed reconnect.
    if(session.readyAt!==undefined && performance.now()-session.readyAt>=STABLE_SESSION_MS)row.failures=0;
    const base=row.diag.phase==='subscription-restore'?Math.max(5000,this.options.retryBaseMs):this.options.retryBaseMs;
    const backoff=Math.min(this.options.retryMaxMs,base*2**Math.min(6,row.failures++));
    const auth=[401,403].includes(error.httpStatus)||[4,5,134,135,'4','5','134','135'].includes(error.code);
    const delay=Math.max(error.retryAfter??0,auth?30000:backoff*.75)+Math.round(this.random()*backoff*.25);
    row.diag.backoff=delay;
    row.retry=setTimeout(()=>{row.diag.reconnects++;void this._connect(row);},delay);
    row.retry.unref?.();
    this._state(row,auth?'AUTH_FAILED':row.diag.lastConnection?'RECONNECTING':'UNAVAILABLE');
  }
  availableLeases(){return MAX_LEASES-this.leases.size+this.optional.size;}
  subscribe(topic,{qos=0,server,owner,priority,optional}={}){
    validateTopic(topic);validateQos(qos);
    const rows=this.rows.filter(row=>!server||row.config.id===server);
    if(!rows.length)throw errorWith('Unknown server','UNKNOWN_SERVER');
    // Time and mailbox replies can be immediate. Restore these and Pin
    // listeners ahead of a long list of exact Topic filters.
    priority ??= /^\/oz\/(?:time|geoip|private)\//.test(topic)?2:/^\/oz\/geohash\/[^/]+$/.test(topic)?1:0;
    if(!Number.isFinite(priority)||optional!==undefined&&typeof optional!=='function')
      throw errorWith('Invalid subscription options','INVALID_OPTION');
    if(this.leases.size>=MAX_LEASES && !optional && this.optional.size){
      const spare=this.optional.values().next().value;
      spare.release();spare.optional();
    }
    if(this.leases.size>=MAX_LEASES)throw errorWith('Subscription lease limit reached','SUBSCRIPTION_LIMIT');
    const id=++this.nextLease;
    const lease={topic,qos,priority,server,owner:typeof owner==='string'?owner:'lease:'+id,optional};
    const update=add=>{
      for(const row of rows){
        let group=row.desired.get(topic);
        if(add){
          if(!group)row.desired.set(topic,group={leases:new Set(),priority,qos});
          group.leases.add(lease);
          group.priority=Math.max(group.priority,priority);group.qos=Math.max(group.qos,qos);
        }else{
          group.leases.delete(lease);
          if(!group.leases.size)row.desired.delete(topic);
          else{
            group.priority=-Infinity;group.qos=0;
            for(const other of group.leases){
              group.priority=Math.max(group.priority,other.priority);group.qos=Math.max(group.qos,other.qos);
            }
          }
        }
        if(row.failed.get(topic)?.qos!==row.desired.get(topic)?.qos)row.failed.delete(topic);
        this._schedule(row);
      }
      this._routesChanged();
    };
    lease.release=()=>{
      if(!this.leases.delete(id))return;
      this.optional.delete(lease);update(false);
    };
    this.leases.set(id,lease);
    if(optional)this.optional.add(lease);
    update(true);
    return lease.release;
  }
  _granted(row,topic){
    const grant=row.actual.get(topic),group=row.desired.get(topic);
    return !!group && grant?.requested===group.qos && grant.grant===group.qos;
  }
  async waitForSubscription(topic,{server,timeoutMs=10000,signal}={}){
    validateTopic(topic);
    if(server && !this.rows.some(row=>row.config.id===server))throw errorWith('Unknown server','UNKNOWN_SERVER');
    if(!Number.isFinite(timeoutMs)||timeoutMs<1||timeoutMs>2147400000)throw errorWith('Invalid subscription timeout','INVALID_TIMEOUT');
    signal?.throwIfAborted();
    const check=()=>this.rows.some(row=>(!server || row.config.id===server)&&this._connected(row)&&this._granted(row,topic));
    if(check())return;
    return new Promise((resolve,reject)=>{
      let settled=false;
      const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);this.off('status',changed);signal?.removeEventListener('abort',aborted);error?reject(error):resolve();};
      const changed=()=>{if(check())finish();else if(!this.running)finish(errorWith('Transport stopped','TRANSPORT_STOPPED'));};
      const aborted=()=>finish(signal.reason??errorWith('Subscription wait canceled','OPERATION_CANCELED'));
      const timer=setTimeout(()=>finish(errorWith('Subscription was not acknowledged','SUBSCRIPTION_TIMEOUT')),timeoutMs);
      this.on('status',changed);signal?.addEventListener('abort',aborted,{once:true});
      if(signal?.aborted)aborted();else changed();
    });
  }
  _schedule(row){
    if(!row.session?.client?.connected||row.scheduled)return;
    row.scheduled=true;
    queueMicrotask(()=>{row.scheduled=false;void this._reconcile(row);});
  }
  _nextBatch(row){
    const now=this.now();
    let next=Infinity;
    for(const [topic,failure] of row.failed){
      if((row.desired.get(topic)?.qos??null)!==failure.qos || !row.actual.has(topic)){
        row.failed.delete(topic);continue;
      }
      if(failure.at>now)next=Math.min(next,failure.at);
    }
    const blocked=topic=>row.failed.get(topic)?.at>now;
    const routes=[];
    // Remove the stale audience before acquiring new routes. A topic with
    // unknown SUBACK is still a possible broker-side subscription.
    for(const topic of row.actual.keys()){
      if(!row.desired.has(topic)&&!blocked(topic))routes.push({topic,qos:null});
      if(routes.length===FILTER_BATCH)break;
    }
    if(!routes.length){
      for(const [topic,group] of row.desired){
        if(!this._granted(row,topic)&&!blocked(topic))routes.push({topic,qos:group.qos,priority:group.priority});
      }
      routes.sort((a,b)=>b.priority-a.priority);
    }
    const topics=[],qos=routes[0]?.qos;
    let bytes=0;
    for(const route of routes){
      if(route.qos!==qos)continue;
      bytes+=Buffer.byteLength(route.topic)+3;
      if(bytes>MAX_PACKET)break;
      topics.push(route.topic);
      if(topics.length===FILTER_BATCH)break;
    }
    return {topics,qos,next};
  }
  _retryRoute(row,topic,qos,rejected){
    const last=row.failed.get(topic);
    const attempts=last?.qos===qos?Math.min(6,last.attempts+1):1;
    const delay=Math.min(300000,this.options.subscriptionRetryBaseMs*2**(attempts-1))*(.8+this.random()*.4);
    row.failed.set(topic,{qos,at:this.now()+delay,rejected,attempts});
    row.diag.subscriptionErrors=(row.diag.subscriptionErrors??0)+1;
    row.diag.lastOperationError=rejected?'SUBACK rejected':'Subscription acknowledgement pending';
  }
  async _reconcile(row){
    const session=row.session,client=session?.client;
    if(!client?.connected)return;
    if(session.busy){session.dirty=true;return;}
    session.busy=true;
    clearTimeout(row.subscriptionRetry);row.subscriptionRetry=null;
    try{
      while(row.session===session && client.connected){
        session.dirty=false;
        const {topics,qos,next}=this._nextBatch(row);
        if(!topics.length){
          if(next!==Infinity){
            row.subscriptionRetry=setTimeout(()=>this._schedule(row),Math.max(1,next-this.now()));
            row.subscriptionRetry.unref?.();
          }else{
            session.readyAt??=performance.now();row.diag.phase='connected';
            this._state(row,'READY');
          }
          return;
        }
        row.diag.phase='subscription-restore';this._state(row,'RESTORING');
        if(row.session!==session)return;
        if(session.dirty)continue;
        const delay=row.nextFilterAt-performance.now();
        if(delay>0){
          // Retain the broker's per-filter pacing debt across reconnects and
          // recompute this group after the wait in case ownership changed.
          await sleep(Math.ceil(delay),undefined,{signal:session.abort.signal});
          continue;
        }
        if(!capacity(client))throw errorWith('MQTT acknowledgement capacity reached','MQTT_BUSY');
        row.nextFilterAt=performance.now()+topics.length*MS_PER_FILTER;
        for(const topic of topics)row.actual.set(topic,{});
        const filters=topics.length===1?topics[0]:topics;
        let codes;
        try{
          if(qos===null){
            await deadline(done=>client.unsubscribe(filters,done),this.options.operationTimeoutMs,session.abort.signal);
          }else{
            codes=await deadline(done=>client.subscribe(filters,{qos},(error,grants,suback)=>{
              // MQTT.js reports a mixed positive/negative SUBACK through the
              // error path. Only the packet's positional grants are authoritative.
              const values=error?(error.packet?.granted??suback?.granted):grants?.map(grant=>grant.qos);
              if(!Array.isArray(values)||values.length!==topics.length)
                done(error??errorWith('Malformed SUBACK','SUBACK_INVALID'));
              else done(null,values);
            }),this.options.operationTimeoutMs,session.abort.signal);
          }
        }catch(error){
          // Give a lost ACK one retry. If it persists, discard the clean
          // session before unacknowledged MQTT operations exhaust capacity.
          if(row.session!==session || error.code!=='MQTT_TIMEOUT' ||
             topics.some(topic=>row.failed.has(topic)))throw error;
          for(const topic of topics)this._retryRoute(row,topic,qos,false);
          this._routesChanged();continue;
        }
        if(row.session!==session)return;
        topics.forEach((topic,index)=>{
          if(qos===null)row.actual.delete(topic);
          else if(codes[index]===qos)row.actual.set(topic,{requested:qos,grant:qos});
          else{
            this._retryRoute(row,topic,qos,true);return;
          }
          row.failed.delete(topic);
        });
        this._routesChanged();
      }
    }catch(error){
      if(row.session===session)this._lost(row,session,error);
    }finally{
      session.busy=false;
      if(row.session===session && session.dirty)this._schedule(row);
    }
  }
  async publish(topic,payload,{qos=0,server,retain=false,timeoutMs=this.options.operationTimeoutMs,signal}={}){
    validateTopic(topic);validateQos(qos);
    if(retain)throw errorWith('OZ publications must be non-retained','RETAIN_FORBIDDEN');
    if(!Number.isFinite(timeoutMs)||timeoutMs<1||timeoutMs>2147400000)throw errorWith('Invalid publish timeout','INVALID_TIMEOUT');
    const bytes=typeof payload==='string'?Buffer.from(payload):payload instanceof Uint8Array?payload:Buffer.from(JSON.stringify(payload));
    if(bytes.length>MAX_PACKET)throw errorWith('MQTT payload exceeds OZ packet limit','PAYLOAD_TOO_LARGE');
    if(server && !this.rows.some(row=>row.config.id===server))throw errorWith('Unknown server','UNKNOWN_SERVER');
    const row=this.rows.find(row=>(!server || row.config.id===server)&&this._connected(row));
    if(!row)throw errorWith('No connected OZ server','NETWORK_UNAVAILABLE');
    const session=row.session,client=session.client;
    if(row.pending>=64 || qos>0&&!capacity(client))throw errorWith('Transport is busy','MQTT_BUSY');
    const abort=signal?AbortSignal.any([session.abort.signal,signal]):session.abort.signal;
    row.pending++;
    try{
      await deadline(done=>client.publish(topic,bytes,{qos,retain:false},done),timeoutMs,abort);
      if(row.session!==session)throw errorWith('Connection generation changed','CONNECTION_CHANGED');
      return {server:row.config.id,status:qos?'broker-acknowledged':'sent',qos};
    }catch(error){
      if(row.session===session){
        row.diag.publishErrors=(row.diag.publishErrors??0)+1;row.diag.lastOperationError='Publication operation failed';
        if(error.code==='MQTT_TIMEOUT')this._lost(row,session,error);else this._notify();
      }
      throw error;
    }
    finally{row.pending--;}
  }
  // Forwarding evidence for signed public frames only. A self-echo says
  // nothing about whether any peer saw the publication.
  async publishConfirmed(topic,payload,{server,timeoutMs=this.options.operationTimeoutMs,echoTimeoutMs=5000,
    signal,qos=0,retain=false}={}){
    validateTopic(topic);
    if(retain)throw errorWith('OZ publications must be non-retained','RETAIN_FORBIDDEN');
    if(qos!==0)throw errorWith('Forwarding checks require QoS 0','INVALID_QOS');
    if(!Number.isFinite(echoTimeoutMs)||echoTimeoutMs<1||echoTimeoutMs>2147400000)
      throw errorWith('Invalid echo timeout','INVALID_TIMEOUT');
    signal?.throwIfAborted();
    const row=this.rows.find(row=>(!server||row.config.id===server)&&this._connected(row));
    if(!row)throw errorWith('No connected OZ server','NETWORK_UNAVAILABLE');
    const session=row.session;
    const abort=signal?AbortSignal.any([session.abort.signal,signal]):session.abort.signal;
    const bytes=Buffer.from(typeof payload==='string'||payload instanceof Uint8Array?payload:JSON.stringify(payload));
    if(bytes.length>MAX_PACKET)throw errorWith('MQTT payload exceeds OZ packet limit','PAYLOAD_TOO_LARGE');
    const id=row.config.id;
    let release,echo;
    try{
      // A withdrawn Beacon may already have released its normal subscription.
      if(!this._granted(row,topic)||[...row.desired.get(topic).leases].every(lease=>lease.owner==='forwarding-check')){
        release=this.subscribe(topic,{owner:'forwarding-check',server:id});
        await this.waitForSubscription(topic,{server:id,timeoutMs,signal:abort});
      }
      abort.throwIfAborted();
      if(!this._granted(row,topic))throw errorWith('Subscription changed','SUBSCRIPTION_CHANGED');
      if(session.echoes.size>=64)throw errorWith('Transport is busy','MQTT_BUSY');
      // Register before sending: a loopback broker may echo before the
      // MQTT.js completion callback for this publication.
      const received=new Promise(resolve=>{echo={topic,bytes,resolve};session.echoes.add(echo);});
      const result=await this.publish(topic,bytes,{server:id,timeoutMs,signal:abort});
      let forwarded=true;
      try{await deadline(done=>received.then(()=>done()),echoTimeoutMs,abort);}
      catch(error){if(error.code!=='MQTT_TIMEOUT')throw error;forwarded=false;}
      return {...result,forwarded};
    }finally{
      if(echo)session.echoes.delete(echo);
      release?.();
    }
  }
  async _health(row){
    const session=row.session,client=session?.client;
    if(!client?.connected || session.probing)return;
    if(this.now()-(row.diag.lastVerified||row.diag.lastConnection)<this.options.healthSilenceMs)return;
    session.probing=true;row.diag.healthState='probing';row.diag.healthProbes++;this._notify();
    let received;
    try{
      await deadline(done=>{
        received=packet=>{if(packet.cmd==='pingresp')done();};
        client.on('packetreceive',received);
        client.sendPing();
      },this.options.healthDeadlineMs,session.abort.signal);
      if(row.session===session){row.diag.healthState='passive';row.diag.lastVerified=this.now();this._notify();}
    }catch{
      if(row.session===session){
        row.diag.healthState='failed';this._lost(row,session,errorWith('MQTT silence probe expired','MQTT_SILENCE'));
      }
    }finally{
      if(received)client.off('packetreceive',received);
      session.probing=false;
    }
  }
}

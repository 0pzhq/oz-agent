/**
 * OZ-AGENT-001 Ring 0.
 * Protocol: OZ-CLIENT-082 data.js prepareAdmission052/rd and
 * protocol-controllers.js validateSilence052/reconcileSubscriptions052.
 * Host adaptation only: Node persistence is supplied by the caller, MQTT.js
 * remains responsible for packet identifiers, acknowledgement and keepalive.
 */
import {EventEmitter} from 'node:events';
import {webcrypto, randomUUID} from 'node:crypto';
import {mqtt,HttpsProxyAgent} from './vendor/runtime-deps.mjs';
import {request as httpsRequest} from 'node:https';
import {Readable} from 'node:stream';

const ADMISSION = 'oz-admission-v1';
const CURVE = {name:'ECDSA',namedCurve:'P-256'};
const SIGN = {name:'ECDSA',hash:'SHA-256'};
const encoder = new TextEncoder();
const b64 = bytes => Buffer.from(bytes).toString('base64url');
const CONNECTED = new Set(['CONNECTED','RESTORING','READY']);
const MAX_PACKET = (2 << 20) - 4096;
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
async function requestAdmission(url,options) {
  const proxy=proxyForUrl(url);
  if(!proxy)return fetch(url,options);
  return new Promise((resolve,reject)=>{
    const agent=new HttpsProxyAgent(proxy);
    const request=httpsRequest(url,{method:'POST',agent,signal:options.signal},response=>{
      response.once('close',()=>agent.destroy());
      try{
        const headers=new Headers();
        for(const [key,value] of Object.entries(response.headers))if(value!==undefined)
          headers.set(key,Array.isArray(value)?value.join(', '):String(value));
        resolve(new Response(Readable.toWeb(response),{status:response.statusCode,headers}));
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
export async function prepareAdmission({server,installation,clientId,signal,fetchImpl=requestAdmission,now=Date.now}) {
  const config=validateServer(server);
  const keys=installation?.privateKey?installation:await importInstallation(installation);
  signal?.throwIfAborted();
  const response=await fetchImpl(config.admission,{
    method:'POST',redirect:'error',cache:'no-store',credentials:'omit',signal,
  });
  if(!response.ok){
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
  const material=encoder.encode([ADMISSION,config.url,challenge.nonce,clientId,keys.publicKey].join('\n'));
  const signature=b64(await webcrypto.subtle.sign(SIGN,keys.privateKey,material));
  signal?.throwIfAborted();
  const clock=Date.parse(response.headers.get('date'));
  return {
    username:ADMISSION,
    password:JSON.stringify({nonce:challenge.nonce,publicKey:keys.publicKey,signature}),
    serverSeconds:Number.isFinite(clock)?Math.floor(clock/1000):undefined,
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
function validateQos(qos) {if(qos!==0 && qos!==1)throw errorWith('OZ supports QoS 0 discovery and QoS 1 transactions','INVALID_QOS');}
const capacity=client=>Object.keys(client.outgoing ?? {}).length<64;
function failureEvidence(error,client) {
  const cmd=error?.packet?.cmd;
  if(['puback','pubrec','pubrel','pubcomp','suback','unsuback'].includes(cmd))return false;
  if(['connack','disconnect'].includes(cmd))return true;
  if(!client.connected || client.stream?.destroyed || client.stream?.writableEnded)return true;
  return ['ECONNRESET','ECONNREFUSED','ETIMEDOUT','EPIPE','ENETUNREACH','EHOSTUNREACH'].includes(error?.code);
}

export class Transport extends EventEmitter {
  constructor({servers,installation,connectImpl=mqtt.connect,fetchImpl=requestAdmission,now=Date.now,random=Math.random,
    admissionTimeoutMs=12000,connectTimeoutMs=10000,operationTimeoutMs=10000,
    retryBaseMs=1000,retryMaxMs=30000,subscriptionRetryBaseMs=10000,
    healthSilenceMs=60000,healthDeadlineMs=6500}={}) {
    super();
    if(!Array.isArray(servers)||!servers.length||servers.length>16)throw errorWith('Configure one to sixteen OZ servers','INVALID_SERVERS');
    const configs=servers.map(validateServer);
    if(new Set(configs.map(x=>x.id)).size!==configs.length)throw errorWith('Server ids must be unique','INVALID_SERVERS');
    this.options={admissionTimeoutMs,connectTimeoutMs,operationTimeoutMs,retryBaseMs,retryMaxMs,subscriptionRetryBaseMs,healthSilenceMs,healthDeadlineMs};
    for(const [key,value] of Object.entries(this.options))if(!Number.isFinite(value)||value<1||value>2147400000)throw errorWith(`Invalid ${key}`,'INVALID_OPTION');
    this.installation=installation;this.connectImpl=connectImpl;this.fetchImpl=fetchImpl;this.now=now;this.random=random;
    this.running=false;this.leases=new Map();this.nextLease=0;this.initialization=null;
    this.rows=configs.map(config=>({config,clientId:'oz-'+randomUUID(),session:null,retry:null,subscriptionRetry:null,
      failures:0,pending:0,actual:new Map(),failed:new Map(),diag:{id:config.id,endpoint:config.url,state:'STOPPED',
        generation:0,reconnects:0,backoff:0,rx:0,tx:0,lastError:null,healthState:'passive',healthProbes:0}}));
  }
  status(){
    return this.rows.map(row=>({...row.diag,subscriptions:[...this._desired(row)].map(([topic,qos])=>({
      topic,qos,granted:row.actual.get(topic)?.grant,
      owners:[...this.leases.values()].filter(lease=>lease.topic===topic&&(!lease.server||lease.server===row.config.id)).map(lease=>lease.owner),
      status:row.actual.get(topic)?.requested===qos?'acknowledged':row.failed.get(topic)?.rejected?'rejected':'pending',
    }))}));
  }
  _notify(){this.emit('status',this.status());}
  _state(row,state){row.diag.state=state;this._notify();}
  _desired(row){
    const desired=new Map();
    for(const lease of this.leases.values())if(!lease.server || lease.server===row.config.id)
      desired.set(lease.topic,Math.max(lease.qos,desired.get(lease.topic) ?? 0));
    return desired;
  }
  _connected(row){return !!row.session?.client?.connected && CONNECTED.has(row.diag.state);}
  async start({timeoutMs=15000}={}) {
    if(!Number.isFinite(timeoutMs)||timeoutMs<=0)throw errorWith('Invalid startup timeout','INVALID_TIMEOUT');
    if(!this.initialization)this.initialization=importInstallation(this.installation).then(keys=>(this.keys=keys));
    await this.initialization;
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
    this.running=false;clearInterval(this.healthTimer);this.healthTimer=null;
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
    const session={abort:new AbortController(),client:null,busy:false,dirty:false,probing:false};
    row.session=session;row.actual.clear();row.failed.clear();row.diag.generation++;
    row.diag.backoff=0;row.diag.phase='admission';this._state(row,'CONNECTING');
    try{
      const signal=AbortSignal.any([session.abort.signal,AbortSignal.timeout(this.options.admissionTimeoutMs)]);
      const admission=await prepareAdmission({server:row.config,installation:this.keys,clientId:row.clientId,signal,fetchImpl:this.fetchImpl,now:this.now});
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
        row.failures=0;row.diag.lastConnection=this.now();row.diag.lastRx=this.now();row.diag.lastError=null;
        row.diag.failureCode=null;row.diag.failureStage=null;row.diag.phase='connected';row.diag.healthState='passive';
        this._state(row,'CONNECTED');void this._reconcile(row);
      });
      for(const [event,field] of [['packetreceive','rx'],['packetsend','tx']])client.on(event,()=>{
        if(!current())return;row.diag[field]++;row.diag[field==='rx'?'lastRx':'lastTx']=this.now();
      });
      client.on('message',(topic,payload,packet={})=>{
        if(!current() || payload.length>MAX_PACKET)return;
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
    const backoff=Math.min(this.options.retryMaxMs,this.options.retryBaseMs*2**Math.min(5,row.failures++));
    const auth=[4,5,134,135,'4','5','134','135'].includes(error.code);
    const delay=Math.max(error.retryAfter??0,auth?30000:backoff*.75)+Math.round(this.random()*backoff*.25);
    row.diag.backoff=delay;
    row.retry=setTimeout(()=>{row.diag.reconnects++;void this._connect(row);},delay);
    row.retry.unref?.();
    this._state(row,auth?'AUTH_FAILED':row.diag.lastConnection?'RECONNECTING':'UNAVAILABLE');
  }
  subscribe(topic,{qos=0,server,owner}={}){
    validateTopic(topic);validateQos(qos);
    if(server && !this.rows.some(row=>row.config.id===server))throw errorWith('Unknown server','UNKNOWN_SERVER');
    if(this.leases.size>=8192)throw errorWith('Subscription lease limit reached','SUBSCRIPTION_LIMIT');
    const id=++this.nextLease;this.leases.set(id,{topic,qos,server,owner:typeof owner==='string'?owner:'lease:'+id});
    for(const row of this.rows)if(!server || server===row.config.id)void this._reconcile(row);
    this._notify();let released=false;
    return ()=>{if(released)return;released=true;this.leases.delete(id);
      for(const row of this.rows)if(!server || server===row.config.id)void this._reconcile(row);this._notify();};
  }
  async waitForSubscription(topic,{server,timeoutMs=10000,signal}={}){
    validateTopic(topic);
    if(server && !this.rows.some(row=>row.config.id===server))throw errorWith('Unknown server','UNKNOWN_SERVER');
    if(!Number.isFinite(timeoutMs)||timeoutMs<1||timeoutMs>2147400000)throw errorWith('Invalid subscription timeout','INVALID_TIMEOUT');
    signal?.throwIfAborted();
    const check=()=>this.status().some(row=>(!server || row.id===server)&&CONNECTED.has(row.state)&&row.subscriptions.some(sub=>sub.topic===topic&&sub.status==='acknowledged'));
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
  async _reconcile(row){
    const session=row.session,client=session?.client;
    if(!client?.connected)return;
    if(session.busy){session.dirty=true;return;}
    session.busy=true;
    try{
      const desired=this._desired(row);
      for(const topic of new Set([...row.actual.keys(),...desired.keys()])){
        if(row.session!==session)return;
        const qos=desired.has(topic)?desired.get(topic):null;
        const actual=row.actual.get(topic),failed=row.failed.get(topic);
        if(qos===null&&!actual || qos!==null&&actual?.requested===qos){row.failed.delete(topic);continue;}
        if(failed?.qos===qos && failed.at>this.now())continue;
        this._state(row,'RESTORING');let rejected=false;
        try{
          if(!capacity(client))throw errorWith('MQTT acknowledgement capacity reached','MQTT_BUSY');
          row.actual.set(topic,{}); // A lost SUBACK still requires later UNSUBSCRIBE.
          if(qos===null){
            await deadline(done=>client.unsubscribe(topic,done),this.options.operationTimeoutMs,session.abort.signal);
            if(row.session!==session)return;row.actual.delete(topic);
          }else{
            const grants=await deadline(done=>client.subscribe(topic,{qos},(error,rows)=>{
              if(error?.packet?.granted?.some(grant=>grant>=128))done(null,[]);else done(error,rows);
            }),this.options.operationTimeoutMs,session.abort.signal);
            if(row.session!==session)return;
            if(!grants?.length || grants[0].qos!==qos){rejected=true;throw errorWith('SUBACK rejected','SUBACK_REJECTED');}
            row.actual.set(topic,{requested:qos,grant:grants[0].qos});
          }
          row.failed.delete(topic);
        }catch{
          if(row.session!==session || session.abort.signal.aborted)return;
          const attempts=failed?.qos===qos?Math.min(6,failed.attempts+1):1;
          const delay=Math.min(300000,this.options.subscriptionRetryBaseMs*2**(attempts-1))*(.8+this.random()*.4);
          row.failed.set(topic,{qos,at:this.now()+delay,rejected,attempts});
          row.diag.subscriptionErrors=(row.diag.subscriptionErrors??0)+1;
          row.diag.lastOperationError=rejected?'SUBACK rejected':'Subscription acknowledgement pending';this._notify();
        }
      }
      if(row.session===session)this._state(row,'READY');
    }finally{
      session.busy=false;
      if(row.session===session){
        clearTimeout(row.subscriptionRetry);let next=Infinity;
        for(const [topic,retry] of row.failed){
          if(!row.actual.has(topic)&&!this._desired(row).has(topic)){row.failed.delete(topic);continue;}
          next=Math.min(next,retry.at);
        }
        if(next!==Infinity){row.subscriptionRetry=setTimeout(()=>void this._reconcile(row),Math.max(1,next-this.now()));row.subscriptionRetry.unref?.();}
        if(session.dirty){session.dirty=false;queueMicrotask(()=>void this._reconcile(row));}
      }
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
      return {server:row.config.id,status:qos?'broker-acknowledged':'sent',qos};
    }catch(error){row.diag.publishErrors=(row.diag.publishErrors??0)+1;row.diag.lastOperationError='Publication operation failed';this._notify();throw error;}
    finally{row.pending--;}
  }
  async _health(row){
    const session=row.session,client=session?.client;
    if(!client?.connected || session.probing)return;
    const last=row.diag.lastRx??row.diag.lastConnection??this.now();
    if(this.now()-last<this.options.healthSilenceMs){row.diag.healthState='passive';return;}
    session.probing=true;row.diag.healthState='probing';row.diag.healthProbes++;this._notify();
    try{
      await deadline(done=>{
        const received=()=>{client.off('packetreceive',received);done();};
        client.on('packetreceive',received);
        const clean=()=>client.off('packetreceive',received);
        session.abort.signal.addEventListener('abort',clean,{once:true});
        const cleanupTimer=setTimeout(()=>{clean();session.abort.signal.removeEventListener('abort',clean);},this.options.healthDeadlineMs);
        cleanupTimer.unref?.();
        if(!session.healthPublishPending && capacity(client)){
          session.healthPublishPending=true;
          try{client.publish('/oz/health/v1/'+row.clientId,'1',{qos:1,retain:false},()=>{session.healthPublishPending=false;});}
          catch{session.healthPublishPending=false;}
        }
      },this.options.healthDeadlineMs,session.abort.signal);
      if(row.session===session){row.diag.healthState='passive';row.diag.lastVerified=this.now();this._notify();}
    }catch{
      if(row.session===session && this.now()-(row.diag.lastRx??last)>=this.options.healthSilenceMs){
        row.diag.healthState='failed';this._lost(row,session,errorWith('MQTT silence probe expired','MQTT_SILENCE'));
      }
    }finally{session.probing=false;}
  }
}

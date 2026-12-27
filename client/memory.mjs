/** Node event adapter for the unmodified OZ-CLIENT network-memory controller. */
import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import {NetworkMemoryController052} from './vendor/protocol-controllers.mjs';

const CONNECTED=new Set(['CONNECTED','RESTORING','READY']);
const generation=row=>JSON.stringify([row?.generation??0,row?.lastConnection]);
const REPLY='/oz/time/v1/reply';
const REQUEST='/oz/time/v1/request';

class TransportAdapter extends EventTarget {
  constructor(transport){super();this.source=transport;}
  status(){return this.source.status();}
  publish({topic,payload,qos,server,timeout,signal}){
    return this.source.publish(topic,payload,{qos,server,timeoutMs:timeout,signal}).then(result=>result.status);
  }
}

/**
 * onRows(event, rows, metadata) receives only structurally valid historical
 * records. The owner MUST additionally verify packet signatures, replay order,
 * current Beacon authorization and embedded INTRO address proofs before use.
 */
export class MemoryClient extends EventEmitter {
  constructor({transport,onRows,listenMs,retries,now=Date.now,usable=()=>true}={}){
    super();
    if(!transport || typeof onRows!=='function')throw new Error('MemoryClient requires transport and onRows');
    this.transport=transport;this.onRows=onRows;this.now=now;this.usable=usable;this.options={};
    if(listenMs!==undefined)this.options.listenMs=listenMs;
    if(retries!==undefined)this.options.retries=retries;
    this.running=false;this.policies=new Map();this.pending=new Map();this.requested=new Map();
    this.counters={acceptedRows:0,rejectedRows:0,policyRequests:0,policyFailures:0};
    this._status=()=>this._changed();this._message=event=>this._receive(event);
  }
  start(){
    if(this.running)return;this.running=true;
    this.adapter=new TransportAdapter(this.transport);
    this.controller=new NetworkMemoryController052(this.adapter,this.options);
    this.controller.onRows(async(event,rows,metadata)=>{
      if(!this.running || event.signal?.aborted || !this._authorized(event))return;
      if(!this.usable())return;
      const now=this.now();
      const valid=rows.filter(row=>{
        const packet=row?.packet;
        const good=row && typeof row==='object' && row.source===event.topic &&
          Number.isSafeInteger(row.at) && row.at>0 && Number.isSafeInteger(row.expires) && row.expires>now &&
          packet?.kind==='participant' && packet.action==='upsert' && row.at===packet.at && packet.at<=now+5000;
        if(!good)this.counters.rejectedRows++;return good;
      });
      if(!valid.length)return;
      await this.onRows(event,valid,metadata);this.counters.acceptedRows+=valid.length;
    });
    this.controller.addEventListener('complete',event=>this.emit('complete',event.detail));
    this.transport.on('status',this._status);this.transport.on('message',this._message);
    this.releaseReply=this.transport.subscribe(REPLY,{qos:0});
    this._changed();
  }
  stop(){
    if(!this.running)return;this.running=false;
    this.transport.off('status',this._status);this.transport.off('message',this._message);
    this.controller?.stop();this.releaseReply?.();this.releaseReply=null;
    for(const pending of this.pending.values()){clearTimeout(pending.timer);pending.abort.abort();}
    this.pending.clear();this.requested.clear();this.policies.clear();
  }
  status(){return {running:this.running,...this.controller?.snapshot(),...this.counters,
    policies:[...this.policies].map(([server,policy])=>({server,...policy}))};}
  _authorized(event){
    return this.transport.status().some(row=>row.id===event.server && CONNECTED.has(row.state) &&
      (event.generation===undefined || event.generation===row.generation) &&
      (event.connection===undefined || event.connection===row.lastConnection) &&
      row.subscriptions?.some(sub=>sub.topic===event.topic && sub.status==='acknowledged'));
  }
  _changed(){
    if(!this.running)return;
    this.adapter.dispatchEvent(new Event('status'));
    for(const row of this.transport.status()){
      const version=generation(row);
      if(!CONNECTED.has(row.state)||this.policies.get(row.id)?.generation!==version)this.policies.delete(row.id);
      if(!CONNECTED.has(row.state))this.requested.delete(row.id);
      for(const [nonce,pending] of this.pending)if(pending.server===row.id && (pending.generation!==version || !CONNECTED.has(row.state))){
        clearTimeout(pending.timer);pending.abort.abort();this.pending.delete(nonce);
      }
      if(!CONNECTED.has(row.state))continue;
      if(this.requested.get(row.id)!==version){
        this.requested.set(row.id,version);void this._probe(row.id,version);
      }
    }
  }
  async _probe(server,version){
    const abort=new AbortController(),nonce=randomUUID();
    const pending={server,generation:version,abort,timer:null};this.pending.set(nonce,pending);
    try{
      await this.transport.waitForSubscription(REPLY,{server,timeoutMs:6500,signal:abort.signal});
      if(!this.running || abort.signal.aborted || this.requested.get(server)!==version)return;
      this.counters.policyRequests++;
      pending.timer=setTimeout(()=>{this.counters.policyFailures++;this.pending.delete(nonce);abort.abort();},6500);
      pending.timer.unref?.();
      await this.transport.publish(REQUEST,JSON.stringify({op:'policy',nonce,at:this.now(),key:'',to:'',id:'',sealed:'',cursor:'',sig:'',clientProtocol:'OZ-052'}),
        {server,qos:0,timeoutMs:6500,signal:abort.signal});
    }catch{
      if(this.pending.get(nonce)===pending){this.counters.policyFailures++;clearTimeout(pending.timer);this.pending.delete(nonce);abort.abort();}
    }
  }
  _receive(event){
    if(!this.running || event.retain || !event.payload?.length || !this._authorized(event))return;
    if(event.topic===REPLY && event.payload.length<=1024*1024 && this._authorized(event)){
      try{
        const response=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(event.payload));
        const pending=response.nonce?this.pending.get(response.nonce):null;
        if(response.kind==='oz.time.policy' && response.ok===true && Number.isSafeInteger(response.interval) && response.interval>0 &&
          Array.isArray(response.capabilities) && (!response.nonce || pending?.server===event.server)){
          const row=this.transport.status().find(row=>row.id===event.server);
          if(pending && pending.generation!==generation(row))return;
          if(pending){clearTimeout(pending.timer);this.pending.delete(response.nonce);}
          const capabilities=response.capabilities.filter(value=>typeof value==='string').slice(0,64);
          const seconds=Number.isSafeInteger(response.memoryBroadcastSeconds)&&response.memoryBroadcastSeconds>0?Math.min(3600,response.memoryBroadcastSeconds):15;
          this.policies.set(event.server,{generation:generation(row),protocol:typeof response.protocol==='string'?response.protocol:'legacy',capabilities,memoryBroadcastSeconds:seconds});
          this.controller.serverPolicy(event.server,generation(row),capabilities,seconds);
          this.emit('policy',{server:event.server,...this.policies.get(event.server)});
        }
      }catch{}
    }
    this.adapter.dispatchEvent(new CustomEvent('message',{detail:event}));
  }
}

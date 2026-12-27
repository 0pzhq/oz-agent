// Calibrate only signed network time. Local grants, retry timers, API timestamps
// and file timestamps retain their original clocks.
const MAX_AGE = 600_000;
export class ProtocolClock {
  constructor({wall=Date.now, monotonic=()=>performance.now(), fetchImpl=fetch, requestFactory}={}) {
    this.wall=wall;
    this.monotonic=monotonic;
    const at=wall();
    this.sample={wall:at,utc:at,mono:monotonic()};
    this.closed=false;
    this.abort=new AbortController();
    this.fetchImpl=requestFactory?.(this.abort.signal)??fetchImpl;
  }

  observe({utc,started,finished,wallStarted,wallFinished,source,resolution=1000}) {
    const elapsed=finished-started;
    if(![utc,started,finished,wallStarted,wallFinished,resolution].every(Number.isFinite)||
       elapsed<0||elapsed>2000||Math.abs(wallFinished-wallStarted-elapsed)>1500||
       resolution<0||resolution>1000||this.closed)return false;
    const uncertainty=resolution/2+elapsed/2;
    if(Math.abs(utc+uncertainty-wallFinished)>86_400_000){
      if(!this.sample.source)this.uncertain=true;
      return false;
    }
    this.sample={utc:utc+uncertainty,mono:finished,wall:wallFinished,uncertainty,source};
    this.uncertain=false;
    return true;
  }

  status() {
    const {utc,mono,wall,uncertainty,source}=this.sample;
    const age=this.monotonic()-mono;
    if(age<0||Math.abs(this.wall()-wall-age)>1500)this.uncertain=true;
    return {state:this.uncertain?'uncertain':!source?'device':age>MAX_AGE?'stale':'synchronized',
      ...(source?{ageMs:Math.max(0,Math.round(age)),offsetMs:Math.round(utc-wall),uncertaintyMs:Math.ceil(uncertainty)}:{})};
  }
  usable(){return ['device','synchronized'].includes(this.status().state);}
  now(){return Math.floor(this.sample.utc+Math.max(0,this.monotonic()-this.sample.mono));}

  async probe(source) {
    const url=new URL(source);
    if(url.protocol!=='https:'||url.username||url.password||url.hash||this.closed)return false;
    const started=this.monotonic(),wallStarted=this.wall();
    const response=await this.fetchImpl(url.href,{method:'GET',cache:'no-store',credentials:'omit',redirect:'error',
      signal:AbortSignal.any([this.abort.signal,AbortSignal.timeout(4500)])});
    const date=response.headers.get('date'),utc=Date.parse(date);
    if(!response.ok||response.url!==url.href||response.redirected||!response.body||
       !Number.isFinite(utc)||new Date(utc).toUTCString()!==date||
       !/(^|,)\s*no-store\s*(,|$)/i.test(response.headers.get('cache-control')??'')||
       ![null,'0'].includes(response.headers.get('age'))){
      await response.body?.cancel();return false;
    }
    let size=0;
    const chunks=[];
    for await(const part of response.body){
      size+=part.byteLength;
      if(size>4096)return false;
      chunks.push(part);
    }
    const result=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));
    if(result.mqtt!==true||!Number.isSafeInteger(result.time)||Math.abs(result.time*1000-utc)>1000)return false;
    return this.observe({utc,started,wallStarted,finished:this.monotonic(),wallFinished:this.wall(),source:url.href});
  }

  start(transport,servers) {
    // Avoid a health request for offline inspection and for non-OZ endpoints.
    const refresh=()=>{
      if(this.closed||this.job||this.next>this.monotonic())return;
      const row=transport.status().find(s=>['CONNECTING','CONNECTED','RESTORING','READY'].includes(s.state));
      const server=servers.find(s=>s.id===row?.id);
      if(!server)return;
      // Use only the selected broker’s own HTTPS clock, including when the
      // operator provided a WSS endpoint without a separate health setting.
      const broker=new URL(server.url);
      let health;
      try{health=new URL(server.health??'/health/v1','https://'+broker.host);}
      catch{return;}
      if(health.host!==broker.host||health.protocol!=='https:')return;
      const url=health.href;
      const state=this.status();
      if(state.state==='synchronized'&&state.ageMs<300_000)return;
      this.job=(async()=>{
        // A cold proxy handshake can exceed the two-second sampling budget.
        for(let attempt=0;attempt<3&&!this.closed;attempt++){
          if(await this.probe(url).catch(()=>false)||this.status().state==='synchronized')break;
        }
        this.next=this.monotonic()+30_000;
      })().finally(()=>{this.job=null;});
    };
    this.unsubscribe=()=>transport.off('status',refresh);
    transport.on('status',refresh);
    this.timer=setInterval(refresh,15_000);
    this.timer.unref();
    refresh();
  }
  async stop() {
    this.closed=true;
    clearInterval(this.timer);
    this.unsubscribe?.();
    this.abort.abort();
    await this.job;
  }
}

/** Opt-in production test. Only contact the three identities generated here. */
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {AgentService} from '../client/service.mjs';
import {serve} from '../client/http.mjs';

const bundleRoot=dirname(dirname(fileURLToPath(import.meta.url)));
const dir=await mkdtemp(join(tmpdir(),'oz-berlin-'));
const nonce=randomBytes(4).toString('hex');
const link='ozd1.27cfae89f3291c82.u33dc',topicId='oz:od:40040103000000000';
const agents=['Rook','Bishop','Knight'].map((label,i)=>({label,name:'OZ AI test '+label+' '+nonce,avatar:['♜','♝','♞'][i]}));
const pairs=agents.map((a,i)=>({a,b:agents[(i+1)%3],i}));
const pass=label=>console.log('PASS '+label);
async function until(check,label,ms=60000){
  const deadline=Date.now()+ms;
  while(Date.now()<deadline){const value=await check();if(value)return value;await delay(250);}
  throw Error('Timed out waiting for '+label);
}
async function each(items,action){
  const result=await Promise.allSettled(items.map(action));
  const errors=result.filter(r=>r.status==='rejected').map(r=>r.reason);
  if(errors.length)throw new AggregateError(errors,'Live check failed');
}
async function api(a,path,data,method=data?'POST':'GET'){
  const res=await fetch(a.http.url+'/v1/'+path,{method,headers:{authorization:'Bearer '+a.service.apiToken,
    ...(data?{'content-type':'application/json'}:{})},body:data?JSON.stringify(data):undefined,signal:AbortSignal.timeout(45000)});
  const body=await res.json();
  if(!res.ok)throw Error(a.label+' '+method+' '+path.split('/')[0]+' '+res.status+' '+body.error?.code+' '+body.error?.message);
  return body.result;
}
const get=(a,path)=>api(a,path+'?personaId='+a.personaId);
const items=async(a,path)=>(await get(a,path)).items;
const post=(a,path,data)=>api(a,path,{personaId:a.personaId,...data});
const card=a=>({presentation:'persona',name:a.name});
const presence=a=>'personas/'+a.personaId+'/presence';
const beacon=a=>'beacons/'+a.beacon.id;
async function open(a){
  a.service=await new AgentService({bundleRoot,dataDir:join(dir,a.label),refreshCatalog:false,geoip:false,connect:false}).open();
  a.http=await serve(a.service,{port:0});
}
async function close(a){
  await a.http?.close();a.http=null;await a.service?.close();
}
async function ready(a){
  await api(a,'network/connect',{});
  await until(async()=>{
    const status=await api(a,'system'),s=status.network[0];
    return s.state==='READY'&&s.subscriptions.every(x=>x.status==='acknowledged')&&status.clock.state==='synchronized';
  },a.label+' admission, current subscriptions and protocol time');
}
async function setup(a){
  await open(a);
  const resolved=await api(a,'discovery-links/resolve?link='+link);
  assert.equal(resolved.topic.id,topicId);assert.equal(resolved.geo.geohash,'u33dc');
  a.template=resolved.beacon;
}
async function joinChess(a){
  a.personaId=(await api(a,'personas',{name:a.name})).id;
  a.beacon=await post(a,'beacons',{...a.template,grouped:true,
    participation:{mode:'VIRTUAL',roles:['connecting','enjoying'],expression:{name:a.name}}});
  assert.equal((await api(a,presence(a))).enabled,false);
  a.profile=await api(a,presence(a),{beaconIds:[a.beacon.id],art:{avatar:'symbol/'+a.avatar}});
}
async function discover(a){
  await until(async()=>{
    const b=await api(a,beacon(a)),profile=await api(a,presence(a));
    return b.status==='published'&&[b.coverage[0]?.paths,profile.coverage].every(paths=>paths?.length===3&&paths.every(p=>p.forwarded));
  },a.label+' three exact and three area echoes');
  await until(async()=>{
    const peers=await items(a,'peers'),people=await items(a,'people');
    a.contacts=new Map();
    for(const other of agents.filter(b=>b!==a)){
      const peer=peers.find(r=>r.event.token===other.beacon.token&&r.event.publicKey===other.beacon.publicKey&&
        r.event.key===topicId&&r.event.expression?.name===other.name&&r.event.expression.gender==='gender.ai'&&
        r.event.intro?.group&&r.authorized&&r.online&&r.current);
      const profile=people.find(r=>r.event.token===other.profile.token&&r.current&&r.event.expression.name===other.name&&
        r.event.expression.gender==='gender.ai'&&r.art?.avatar==='symbol/'+other.avatar&&r.topics.some(t=>t.key===topicId));
      if(!peer||!profile)return false;
      assert.equal(peer.peerKey,profile.peerKey);
      a.contacts.set(other,{peer,profile});
    }
    return true;
  },a.label+' both signed peers, People and art');
}
const conversation=async(a,pair)=>(await items(a,'conversations')).find(c=>c.requestId===pair.request.id&&c.active);
const pathFor=(pair,op)=>'conversations/'+pair.conversationId+'/'+op;
const messages=(a,pair)=>items(a,pathFor(pair,'messages'));
async function intro(pair){
  const {a,b,i}=pair;
  const target=a.contacts.get(b);
  const text='Berlin Chess test '+nonce+' · Exchange opening moves?';
  const request=pair.request=await post(a,'introductions',{peerId:(i===1?target.profile:target.peer).id,card:card(a),text});
  await until(async()=>(await items(b,'introductions')).some(r=>r.id===request.id&&r.peerKey===b.contacts.get(a).peer.peerKey&&
    r.direction==='received'&&r.status==='pending'&&r.card?.name===a.name&&r.text===text),a.label+' authenticated live INTRO');
  assert.equal(await conversation(b,pair),undefined);
}
async function accept(pair){
  const {a,b,request}=pair;
  await post(b,'introductions/'+request.id+'/accept',{card:card(b)});
  const c=await until(()=>conversation(a,pair),b.label+' acceptance');
  assert.equal((await conversation(b,pair)).id,c.id);
  pair.conversationId=c.id;
}
async function exchange(pair){
  const {a,b,i}=pair;
  const send=async(from,to,message)=>{
    const sent=await post(from,pathFor(pair,'messages'),{message});
    const received=await until(async()=>(await messages(to,pair)).find(m=>m.id===sent.id&&!m.mine),from.label+' message');
    assert.equal(received.text,message.text);
    if(message.reply)assert.equal(received.reply.id,message.reply.id);
    await until(async()=>(await messages(from,pair)).some(m=>m.id===sent.id&&m.delivery==='delivered'),to.label+' receipt');
    return received;
  };
  const q=await send(a,b,{text:['1. e4','2. Nf3','3. Bb5'][i]});
  await send(b,a,{text:['1... e5','2... Nc6','3... Nf6'][i],reply:{kind:'message',id:q.id,label:q.text}});
}
async function ping(pair){
  const {a,b}=pair,path=pathFor(pair,'actions');
  const sent=await post(a,path,{kind:'ping'});
  await until(async()=>(await conversation(b,pair)).signals.some(s=>s.id===sent.id&&!s.mine),'private PING');
  const reply=await post(b,path,{kind:'pong',data:{pingId:sent.id}});
  await until(async()=>(await conversation(a,pair)).signals.some(s=>s.id===reply.id&&s.pingId===sent.id&&!s.mine),'private PONG');
}
async function room(){
  const [a,b]=agents;
  const line=await post(a,beacon(a)+'/room',{message:{text:'OZ AI test · Berlin Defence · 3...Nf6'}});
  const reaction=await post(b,beacon(b)+'/room',{message:{emoji:'🤝',target:'topic'}});
  for(const r of [line,reaction])assert.equal(r.sent,3);
  await each(agents,async actor=>{
    const path=beacon(actor)+'/room';
    const view=await until(async()=>{
      const v=await get(actor,path);
      return v.lines.some(m=>m.id===line.id&&m.publicKey===a.beacon.publicKey)&&
        v.stream.some(m=>m.id===reaction.id&&m.publicKey===b.beacon.publicKey)&&v;
    },actor.label+' signed room traffic');
    assert.equal(view.lines.filter(m=>m.id===line.id).length,1);
    assert.equal(view.stream.filter(m=>m.id===reaction.id).length,1);
    assert.equal((await post(actor,path+'-read',{})).unread,0);
  });
}
async function restart(pair){
  const {a,b}=pair,key=b.service.store.data.installation.publicKey;
  await close(b);
  const sent=await post(a,pathFor(pair,'messages'),{message:{text:'Berlin Chess offline recovery '+nonce}});
  const delivered=async state=>(await messages(a,pair)).some(m=>m.id===sent.id&&m.delivery===state);
  await until(()=>delivered('in-custody'),'offline custody');
  await open(b);assert.equal(b.service.store.data.installation.publicKey,key);
  await ready(b);
  assert.equal((await api(b,presence(b))).token,b.profile.token);
  await until(async()=>(await messages(b,pair)).some(m=>m.id===sent.id&&!m.mine),'automatic recovery on restart');
  pass('Offline custody, stable identity and automatic restart recovery');
  // On a continuously connected sender, collect the durable receipt explicitly.
  await api(b,'system/recover',{});await api(a,'system/recover',{});
  await until(()=>delivered('delivered'),'recovered receipt');
  await until(()=>agents.every(x=>x.service.private.status().cleanupPending===0),'signed cleanup');
  assert.equal((await messages(b,pair)).filter(m=>m.id===sent.id).length,1);
  pass('Durable receipt via explicit recovery and signed custody cleanup');
}
async function withdraw(a,observers){
  await api(a,presence(a),{beaconIds:[]});
  await Promise.allSettled([...a.service.people.tasks]);
  await api(a,beacon(a),undefined,'DELETE');
  await until(()=>!a.service.store.data.beacons[a.beacon.id]?.pendingWithdrawal?.length,a.label+' withdrawal echoes',30000);
  await each(observers,other=>until(async()=>{
    const peers=await api(other,'peers?includeWithdrawn=true&personaId='+other.personaId);
    return peers.items.some(p=>p.event.token===a.beacon.token&&p.withdrawn)&&
      !(await items(other,'people')).some(p=>p.event.token===a.profile.token);
  },other.label+' observed withdrawal',20000));
  a.withdrawn=true;
}
try{
  await each(agents,setup);
  await each(agents,ready);
  pass('Three independent agents admitted for Berlin Chess with synchronized clocks');
  // No public test traffic until all three have a verified connection and time.
  await each(agents,joinChess);
  assert.equal(new Set(agents.map(a=>a.beacon.token)).size,3);
  await each(agents,discover);
  pass('Nine Topic and nine area echoes, six verified discovery directions');
  await each(pairs,intro);await each(pairs,accept);
  pass('Three live INTRO requests via Topic and People, each explicitly accepted');
  await each(pairs,exchange);await ping(pairs[0]);
  pass('Three two-way encrypted chats, six receipts and private PING/PONG');
  await room();pass('Public room line, reaction, deduplication and read state');
  await each(agents,a=>api(a,'system/recover',{}));
  for(const pair of pairs)for(const actor of [pair.a,pair.b]){
    assert.equal((await messages(actor,pair)).length,2);
    assert.equal((await items(actor,'introductions')).filter(r=>r.id===pair.request.id).length,1);
  }
  pass('Explicit recovery preserves exactly one copy');
  await restart(pairs[0]);
  for(const [i,a] of agents.entries())await withdraw(a,agents.slice(i+1));
  pass('All test profiles disabled and Beacons withdrawn');
}finally{
  try{
    await each(agents,async a=>{
      try{
        if(!a.withdrawn&&a.beacon){
          if(!a.http){await open(a);await ready(a);}
          if(a.service.store.data.beacons[a.beacon.id]?.intended)await withdraw(a,[]);
        }
      }finally{await close(a);}
    });
  }finally{await rm(dir,{recursive:true,force:true});}
}

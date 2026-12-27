import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {ProtocolClock} from '../src/protocol-clock.mjs';
import {geographyFor,beaconPaths,parseRoute,routeForPrefix} from '../src/geo.mjs';
import {checkRoom} from '../src/room.mjs';
import {createIdentity,sha256,signer} from '../src/identity.mjs';
import {sign,encode} from '../src/private-codec.mjs';
import {ART_VERSION,PERSONA_VERSION,signRecord,validArt,verifyRecord} from '../src/persona-record.mjs';
import {EMOJIS,ROLES} from '../src/vendor/live-codec.mjs';

test('protocol clock isolates device skew, stale samples, long trips and clock jumps',async()=>{
  let wall=1_800_000_000_000,mono=500;
  const clock=new ProtocolClock({wall:()=>wall,monotonic:()=>mono});
  const input=()=>({source:'https://test.invalid',utc:wall+38000,started:mono-100,finished:mono,wallStarted:wall-100,wallFinished:wall});
  assert.equal(clock.status().state,'device');
  assert.equal(clock.observe({...input(),started:mono-2100,wallStarted:wall-2100}),false);
  assert.ok(clock.observe(input()));
  assert.equal(clock.now(),wall+38550);
  mono+=600001;wall+=600001;
  assert.equal(clock.status().state,'stale');
  assert.equal(clock.usable(),false);
  assert.ok(clock.observe(input()));
  wall-=5000;
  assert.equal(clock.status().state,'uncertain');
  assert.equal(clock.usable(),false);
  assert.ok(clock.observe(input()));
  assert.equal(clock.usable(),true);
  await clock.stop();
  assert.equal(clock.observe(input()),false);
});

test('health clock rejects insecure, cached, redirected and inconsistent responses',async()=>{
  const wall=1_800_000_000_000,url='https://test.invalid/health/v1';
  let overrides={},called=0;
  const clock=new ProtocolClock({wall:()=>wall,monotonic:()=>100,fetchImpl:async(input,opts)=>{
    called++;
    assert.equal(input,url);assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');
    const {age='0',time=wall/1000,redirected=false}=overrides;
    const {headers,body}=new Response(JSON.stringify({mqtt:true,time}),{headers:{date:new Date(wall).toUTCString(),age,'cache-control':'no-store'}});
    return {ok:true,headers,body,redirected,url};
  }});
  assert.equal(await clock.probe('http://test.invalid/health/v1'),false);
  assert.equal(called,0);
  for(overrides of [{age:'1'},{time:wall/1000-10},{redirected:true}])assert.equal(await clock.probe(url),false);
  overrides={};assert.ok(await clock.probe(url));assert.equal(clock.status().state,'synchronized');
  await clock.stop();
});

test('semantic Pins and virtual scouts have disjoint route namespaces and never infer broader coverage',()=>{
  const pin={type:'metro',identity:'e'.repeat(32),cells:['u33','u32']},topic={hash:'27cfae89f3291c82'};
  const input={geoMode:'semantic',semantic:pin};
  const paths=beaconPaths({...geographyFor(input),topic});
  assert.deepEqual(paths,pin.cells.map(c=>'/oz/semantic/'+c+'/'+pin.identity+'/'+topic.hash));
  for(const path of paths){
    const parsed=parseRoute(path);
    assert.equal(routeForPrefix(parsed.prefix),parsed.base);
    assert.equal(parsed.semanticId,pin.identity);
  }
  for(const scout of ['_','u','u3'])assert.deepEqual(beaconPaths({...geographyFor({geoMode:'scout',scout}),topic}),['/oz/geohash/'+scout+'/'+topic.hash]);
  for(const bad of [{...input,precision:3},{...input,semantic:{...pin,cells:['u33','u33']}},{...input,semantic:{...pin,identity:'abc'}},
    {geoMode:'scout',scout:'u33'},{geoMode:'scout',scout:'#'},{geoMode:'auto',scout:'_'},{semantic:pin}])assert.throws(()=>geographyFor(bad));
  for(const path of ['/oz/geohash/+/abc','/oz/semantic/u3/'+pin.identity,paths[0]+'/x'])assert.equal(parseRoute(path),undefined);
});

test('signed Persona records bind signer, scope and lease, with validated artwork and explicit clearing',async()=>{
  const key=await createIdentity(),now=Date.now(),path='/oz/geohash/u33';
  const verify=(r,p=path,t=now)=>verifyRecord(encode(r),p,'test',t);
  const timing={prefix:'u33',sequence:1,at:now,until:now+180000};
  const record=await signRecord(key,{v:ART_VERSION,...timing,avatar:'symbol/♝',background:'detail-v1/b9055'});
  assert.deepEqual((await verify(record)).art,{avatar:record.avatar,background:record.background});
  const clear=await signRecord(key,{v:ART_VERSION,...timing,sequence:2});
  assert.deepEqual((await verify(clear)).art,{});
  for(const p of [{...record,avatar:'symbol/♞'},{...record,token:'0'.repeat(64)},{...record,unknown:true},
    await signRecord(key,{v:ART_VERSION,...timing,until:now+180001})])assert.equal(await verify(p),undefined);
  assert.equal(await verify(record,path,record.until),undefined);
  assert.equal(await verify(record,'/oz/geohash/u32'),undefined);
  assert.equal(await verify(record,path+'/27cfae89f3291c82'),undefined);
  for(const ref of ['https://invalid/','symbol/aa','detail-v1/b1','detail-v1/a251','detail-v1/a5280'])assert.equal(validArt('avatar',ref),false);
  const withdraw=await signRecord(key,{v:PERSONA_VERSION,...timing,action:'withdraw',revision:1,topics:[]});
  assert.deepEqual((await verify(withdraw)).record,withdraw);
  assert.equal(await verify({...withdraw,expression:{name:'stale'}}),undefined);
});

test('public room packets verify against exact Topic, route, clock and signed field order',async()=>{
  const key=await createIdentity(),now=Date.now(),topic='oz:od:40040103000000000',hash=sha256(topic).slice(0,16);
  const path='/oz/geohash/u33dc/'+hash;
  const draft={kind:'OZ_ROOM',v:'oz-room-1',type:'line',source:'semantic',key:topic,hash,prefix:'u33dc',
    id:'b'.repeat(32),publicKey:key.publicKey,anon:true,at:now,until:now+60000,text:'1. e4'};
  const packet=async d=>({...d,sig:await sign(await signer(key),encode(Object.values(d)))});
  const valid=await packet(draft);
  assert.deepEqual(await checkRoom(encode(valid),path,now),valid);
  for(const invalid of [{...valid,text:'different'},{...valid,extra:true},{text:valid.text,...valid},
    await packet({...draft,text:'♞'.repeat(167)}),await packet({...draft,until:now+60001}),await packet({...draft,key:'oz:od:other'})]){
    assert.equal(await checkRoom(encode(invalid),path,now),undefined);
  }
  assert.equal(await checkRoom(encode(valid),path,valid.until),undefined);
  assert.equal(await checkRoom(encode(valid),path.replace('u33dc','u33'),now),undefined);
  assert.equal(await checkRoom(encode(valid),'/oz/geohash/u33dc',now),undefined);
});

test('OpenAPI lists the shipped room, People and action routes and codec vocabulary',async()=>{
  const {paths,components:{schemas:s}}=JSON.parse(await readFile(new URL('../api/openapi.json',import.meta.url)));
  for(const [path,verbs] of Object.entries({'/v1/people':['get'],'/v1/topic-activity':['get'],
    '/v1/personas/{id}/presence':['get','post'],'/v1/beacons/{id}/room':['get','post'],
    '/v1/beacons/{id}/room-read':['post'],'/v1/conversations/{id}/actions':['post']})){
    for(const method of verbs)assert.ok(paths[path]?.[method]?.operationId,path+' '+method);
  }
  assert.deepEqual(s.Role.enum,ROLES);
  assert.deepEqual(s.Expression.properties.emojis.items.enum,EMOJIS);
  assert.equal(s.Participation.properties.roles.maxItems,ROLES.length);
});

test('only an active broker can trigger a clock probe on its own HTTPS host',async()=>{
  const {EventEmitter}=await import('node:events');
  const transport=new EventEmitter(),calls=[];
  let state='STOPPED';
  transport.status=()=>[{id:'test',state}];
  const server={id:'test',url:'wss://broker.invalid/mqtt',health:'https://different.invalid/health/v1'};
  const clock=new ProtocolClock();
  clock.probe=async url=>{calls.push(url);return true;};
  try{
    clock.start(transport,[server]);
    state='READY';transport.emit('status');
    assert.deepEqual(calls,[]);
    delete server.health;transport.emit('status');await clock.job;
    assert.deepEqual(calls,['https://broker.invalid/health/v1']);
  }finally{await clock.stop();}
});

test('cold clock retries reuse one request session without accepting an excessive RTT',async()=>{
  const {EventEmitter}=await import('node:events');
  let calls=0,opened=0,mono=0,session;
  const transport=new EventEmitter();
  transport.status=()=>[{id:'test',state:'READY'}];
  const utc=1_800_000_000_000;
  const clock=new ProtocolClock({wall:()=>utc+mono,monotonic:()=>mono,requestFactory:signal=>{
    opened++;session=signal;
    return async(url,opts)=>{
      assert.equal(opts.method,'GET');
      mono+=++calls===1?3000:40;
      const time=Math.floor((utc+mono)/1000);
      const {headers,body}=new Response(JSON.stringify({mqtt:true,time}),{headers:{date:new Date(time*1000).toUTCString(),'cache-control':'no-store'}});
      return {ok:true,headers,body,redirected:false,url};
    };
  }});
  try{
    clock.start(transport,[{id:'test',url:'wss://broker.invalid/mqtt'}]);
    await clock.job;
    assert.equal(clock.status().state,'synchronized');
    assert.equal(clock.status().uncertaintyMs,520);
    assert.equal(calls,2);assert.equal(opened,1);
  }finally{await clock.stop();}
  assert.ok(session.aborted);
});

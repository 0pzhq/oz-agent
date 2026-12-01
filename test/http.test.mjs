import test from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {AgentService} from '../src/service.mjs';
import {serve} from '../src/http.mjs';

test('loopback HTTP API enforces authentication, explicit ownership and schema validation',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'oz-http-'));let service,api;
 try{
 service=await new AgentService({dataDir:dir,bundleRoot:resolve('.'),connect:false}).open();api=await serve(service,{port:0});
 const request=async(path,{method='GET',data,headers={},auth=true}={})=>{
  const r=await fetch(api.url+path,{method,headers:{...(auth?{authorization:'Bearer '+service.apiToken}:{}),...(data?{'content-type':'application/json'}:{}),...headers},...(data?{body:JSON.stringify(data)}:{})});return {status:r.status,value:await r.json()};
 };
 assert.equal((await request('/health',{auth:false})).status,200);assert.equal((await request('/v1/system',{auth:false})).status,401);
 assert.equal((await request('/v1/system',{headers:{origin:'https://example.test'}})).status,403);
 const badHost=await new Promise((resolve,reject)=>{const req=http.get(api.url+'/v1/system',{headers:{host:'evil.test',authorization:'Bearer '+service.apiToken}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});req.on('error',reject);});assert.equal(badHost,403);
 const a=(await request('/v1/personas',{method:'POST',data:{name:'Alice'}})).value.result;
 const b=(await request('/v1/personas',{method:'POST',data:{name:'Bob'}})).value.result;
 const topic=(await request('/v1/catalog/search?q=Chess')).value.result.items.find(x=>x.id==='oz:od:40040103000000000');assert(topic);
 const common={personaId:a.id,topicId:topic.id,latitude:0,longitude:0,precision:6,participation:{mode:'VIRTUAL',roles:['connecting'],relevants:[]}};
 const created=await request('/v1/beacons',{method:'POST',data:common});assert.equal(created.status,201);assert.equal(created.value.result.status,'waiting-for-network');assert(!JSON.stringify(created.value).includes('privateKey'));
 assert.equal((await request('/v1/beacons',{method:'POST',data:{...common,precision:7}})).status,400);
 assert.equal((await request('/v1/beacons',{method:'POST',data:{...common,collector:true}})).status,400);
 assert.equal((await request('/v1/peers')).status,400);
 assert.equal((await request('/v1/conversations')).status,400);
 assert.deepEqual((await request('/v1/peers?personaId='+b.id)).value.result.items,[]);
 const list=await request('/v1/beacons?personaId='+a.id);assert.equal(list.value.result.items.length,1);
 assert.equal((await request('/v1/does-not-exist')).status,404);
 const events=await request('/v1/events?personaId='+a.id);assert(events.value.events.every(e=>!e.personaId||e.personaId===a.id));
 const controller=new AbortController();const stream=await fetch(api.url+'/v1/events?stream=1&after='+events.value.cursor,{headers:{authorization:'Bearer '+service.apiToken},signal:controller.signal});assert.equal(stream.status,200);
 const reader=stream.body.getReader();assert(new TextDecoder().decode((await reader.read()).value).includes(': cursor'));controller.abort();await reader.cancel().catch(()=>{});
 await request('/v1/beacons/'+created.value.result.id,{method:'DELETE'});
 assert.equal((await request('/v1/beacons?personaId='+a.id)).value.result.items.length,0);
 }finally{await api?.close();await service?.close();await rm(dir,{recursive:true,force:true});}
});

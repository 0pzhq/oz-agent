import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,readFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {gzipSync} from 'node:zlib';
import {Catalog} from '../src/catalog.mjs';
import {encode} from '../src/geo.mjs';
import {AgentService} from '../src/service.mjs';
import {serve} from '../src/http.mjs';
import {parseDiscoveryToken,parseDiscoveryLink,encodeDiscoveryToken,resolveDiscoveryLink,describeDiscoveryLink} from '../src/discovery-link.mjs';

const exec=promisify(execFile);
// With NODE_USE_ENV_PROXY, Node 22 prints its own experimental proxy warning
// before the CLI's JSON error. Keep every other diagnostic visible.
const resolveArgs=(...args)=>['--disable-warning=UNDICI-EHPA','src/cli.mjs','resolve-link',...args];
const vectors=JSON.parse(await readFile(new URL('./fixtures/ozd1-vectors.json',import.meta.url),'utf8'));
const hash=id=>createHash('sha256').update(id).digest('hex').slice(0,16);
const code=(work,expected)=>assert.throws(work,error=>error.code===expected&&Number.isInteger(error.status));

test('vectors: encode, valid tokens, invalid tokens',()=>{
 assert.equal(hash(vectors.topic.id),vectors.topic.hash);
 for(const v of vectors.encode)assert.equal(encodeDiscoveryToken(v.topicId,v.geohash),v.token,v.token);
 for(const v of vectors.valid){
  const r=parseDiscoveryToken(v.token);
  assert.equal(r.topicHash,v.topicHash);assert.deepEqual({geohash:r.geohash,precision:r.precision,center:r.center,bounds:r.bounds},v.geo);
  assert.equal(encode(r.center.latitude,r.center.longitude,r.precision),r.geohash);
  assert.equal(parseDiscoveryLink(v.url).token,v.token);
 }
 for(const v of vectors.invalid)code(()=>parseDiscoveryToken(v.input),v.code);
});

test('vectors: links',()=>{
 for(const v of vectors.links.valid)assert.equal(parseDiscoveryLink(v.input).token,v.token,v.input);
 for(const v of vectors.links.invalid)code(()=>parseDiscoveryLink(v.input),v.code);
});

const row=(id,extra={})=>({id,n:id,p:'All topics > '+id,t:'topic',...extra});
const build=async(items,dir)=>{
 const document={version:'T',locale:'en',l1:[{id:'oz:l1:x',label:'X',groups:[]}],items};
 const body=JSON.stringify(document);
 return new Catalog({bundledPath:undefined,cacheDir:undefined,expectedSha256:null,fetchImpl:async()=>new Response(gzipSync(body))});
};
test('resolution with a small fixture catalog',async()=>{
 const id='oz:od:40040103000000000';
 const catalog=await build([row(id,{n:'Chess',displayLabel:'Chess · Board Games'}),row('oz:od:1')]);
 code(()=>resolveDiscoveryLink('ozd1.27cfae89f3291c82.u33dc',catalog),'OZD_CATALOG_UNAVAILABLE');
 await catalog.load();
 const ok=resolveDiscoveryLink('https://0pz.me/d/ozd1.27cfae89f3291c82.u33dc.json',catalog);
 assert.equal(ok.topic.id,id);assert.equal(ok.topic.label,'Chess · Board Games');assert.equal(ok.precision,5);
 assert.equal(resolveDiscoveryLink(encodeDiscoveryToken(id,'sv8'),catalog).geohash,'sv8');
 code(()=>resolveDiscoveryLink('ozd1.0000000000000000.u33dc',catalog),'OZD_UNKNOWN_TOPIC');
 code(()=>resolveDiscoveryLink('ozd1.0000000000000000.u33dc',catalog,{topicId:'oz:od:other'}),'OZD_UNKNOWN_TOPIC');
 const missing='oz:od:not-in-this-edition';
 code(()=>resolveDiscoveryLink(`ozd1.${hash(missing)}.u33dc`,catalog,{topicId:missing}),'OZD_CATALOG_MISMATCH');
 code(()=>resolveDiscoveryLink('ozd1.27cfae89f3291c82.u3',catalog),'OZD_UNSUPPORTED_GEO_SCOPE');
 // A hash collision and an ineligible row cannot be built from real SHA-256, so use the reverse-index contract directly.
 const stub=(ids,rows)=>({status:()=>({ready:true}),topicIdsByHash:()=>ids,get:i=>rows[i]??null});
 code(()=>resolveDiscoveryLink('ozd1.27cfae89f3291c82.u33dc',stub(['a','b'],{})),'OZD_AMBIGUOUS_TOPIC');
 code(()=>resolveDiscoveryLink('ozd1.27cfae89f3291c82.u33dc',stub([id],{[id]:{id,key:id,hash:hash(id),adult:true}})),'OZD_INELIGIBLE_TOPIC');
 code(()=>resolveDiscoveryLink('ozd1.27cfae89f3291c82.u33dc',stub([id],{[id]:{id,key:id,hash:'0000000000000000'}})),'OZD_INELIGIBLE_TOPIC');
 code(()=>resolveDiscoveryLink('ozd1.27cfae89f3291c82.u33dc',null),'OZD_CATALOG_UNAVAILABLE');
});

test('reverse index keeps every id per hash and is built once',async()=>{
 const catalog=await build([row('oz:od:1'),row('oz:od:2')]);await catalog.load();
 const index=catalog.index.byHash;assert.equal(catalog.index.byHash,index);
 assert.deepEqual(catalog.topicIdsByHash(hash('oz:od:2')),['oz:od:2']);assert.deepEqual(catalog.topicIdsByHash('ffffffffffffffff'),[]);
});

test('reference Topic resolves in the bundled catalog',async()=>{
 const catalog=new Catalog({bundledPath:resolve('catalog/mainstream.json.gz'),fetchImpl:async()=>{throw Error('no network');}});await catalog.load();
 const result=describeDiscoveryLink('https://0pz.me/d/'+vectors.valid[2].token,catalog,{},'x');
 assert.equal(result.topic.id,vectors.topic.id);assert.equal(result.topic.hash,vectors.topic.hash);
 assert.equal(result.catalog.release,'OZ-MAINSTREAM-003');assert.equal(result.catalog.count,7625);
 assert.deepEqual(result.beacon,{topicId:vectors.topic.id,geoMode:'explicit',latitude:result.geo.center.latitude,longitude:result.geo.center.longitude,precision:result.geo.precision});
 assert.equal(encode(result.beacon.latitude,result.beacon.longitude,result.beacon.precision),result.geo.geohash);
});

test('CLI resolves offline and reports OZD errors',async()=>{
 const link='https://0pz.me/d/ozd1.27cfae89f3291c82.u33dc';
 const env={...process.env,HTTPS_PROXY:'http://127.0.0.1:9',HTTP_PROXY:'http://127.0.0.1:9',OZ_AGENT_DATA_DIR:join(tmpdir(),'oz-no-such-dir-'+process.pid)};
 const {stdout}=await exec(process.execPath,resolveArgs(link),{env,timeout:20000});
 const result=JSON.parse(stdout);assert.equal(result.topic.id,'oz:od:40040103000000000');assert.equal(result.eligibleForLiveParticipation,true);assert.equal(result.beacon.geoMode,'explicit');
 await assert.rejects(exec(process.execPath,resolveArgs('ozd1.0000000000000000.u33dc'),{env}),error=>error.code===1&&JSON.parse(error.stderr).error==='OZD_UNKNOWN_TOPIC');
 await assert.rejects(exec(process.execPath,resolveArgs('ozd1.0000000000000000.u33dc','--topic-id','oz:od:x'),{env}),error=>JSON.parse(error.stderr).error==='OZD_UNKNOWN_TOPIC');
 await assert.rejects(exec(process.execPath,resolveArgs('ozd2.a.b'),{env}),error=>JSON.parse(error.stderr).error==='OZD_UNSUPPORTED_VERSION');
});

test('HTTP route is read-only, authenticated and matches the CLI result',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'oz-link-'));let service,api;
 try{
  service=await new AgentService({dataDir:dir,bundleRoot:resolve('.'),connect:false}).open();api=await serve(service,{port:0});
  const get=async(path,auth=true)=>{const r=await fetch(api.url+path,{headers:auth?{authorization:'Bearer '+service.apiToken}:{}});return {status:r.status,value:await r.json()};};
  const link='https://0pz.me/d/ozd1.27cfae89f3291c82.u33dc';
  assert.equal((await get('/v1/discovery-links/resolve?link='+encodeURIComponent(link),false)).status,401);
  const before=JSON.stringify([service.store.data.beacons,service.store.data.personas]),networkBefore=JSON.stringify(service.transport.status());
  const ok=await get('/v1/discovery-links/resolve?link='+encodeURIComponent(link));
  assert.equal(ok.status,200);
  const {stdout}=await exec(process.execPath,resolveArgs(link),{timeout:20000});
  const cli=JSON.parse(stdout);assert.deepEqual({...ok.value.result,compatibility:null},{...cli,compatibility:null});
  assert.equal((await get('/v1/discovery-links/resolve?link=ozd1.0000000000000000.u33dc')).value.error.code,'OZD_UNKNOWN_TOPIC');
  assert.equal((await get('/v1/discovery-links/resolve?link=ozd1.0000000000000000.u33dc')).status,404);
  assert.equal((await get('/v1/discovery-links/resolve?link=bad')).status,400);
  assert.equal((await get('/v1/discovery-links/resolve')).status,400);
  const mismatch='oz:od:not-in-this-edition';
  assert.equal((await get(`/v1/discovery-links/resolve?link=ozd1.${hash(mismatch)}.u33dc&topicId=${mismatch}`)).value.error.code,'OZD_CATALOG_MISMATCH');
  assert.equal(JSON.stringify([service.store.data.beacons,service.store.data.personas]),before);
  assert.equal(JSON.stringify(service.transport.status()),networkBefore);
  assert.equal(Object.keys(service.store.data.beacons).length,0);
  const post=await fetch(api.url+'/v1/discovery-links/resolve?link='+encodeURIComponent(link),{method:'POST',headers:{authorization:'Bearer '+service.apiToken,'content-type':'application/json'},body:'{}'});assert.equal(post.status,404);
 }finally{await api?.close();await service?.close();await rm(dir,{recursive:true,force:true});}
});

test('CLI resolves a RAW coordinate offline and never substitutes context',async()=>{
 const env={...process.env,HTTPS_PROXY:'http://127.0.0.1:9',HTTP_PROXY:'http://127.0.0.1:9',OZ_AGENT_DATA_DIR:join(tmpdir(),'oz-no-such-dir-raw-'+process.pid)};
 const {stdout}=await exec(process.execPath,resolveArgs('ozd1.27cfae89f3291c82.u33dc'),{env,timeout:20000});
 const r=JSON.parse(stdout);assert.equal(r.topic.id,'oz:od:40040103000000000');assert.equal(r.beacon.topicId,'oz:od:40040103000000000');assert.equal(r.beacon.geoMode,'explicit');
 const cell=JSON.stringify(r);assert.ok(cell.includes('u33dc'));assert.ok(/precision/i.test(cell));
 for(const bad of ['ozd1.zz.u33dc','ozd1.0000000000000000.u33dc']){
  await assert.rejects(exec(process.execPath,resolveArgs(bad),{env}),error=>{const e=JSON.parse(error.stderr);return error.code===1&&/^OZD_/.test(e.error)&&!error.stdout&&!e.topic&&!e.beacon;});
 }
});

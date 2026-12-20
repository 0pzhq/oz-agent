import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {Catalog,CATALOG_URL,CATALOG_SHA256} from '../src/catalog.mjs';
import {AgentService} from '../src/service.mjs';
import {StateStore} from '../src/store.mjs';
const bundledPath=resolve('catalog/mainstream.json.gz');
const body=gunzipSync(await readFile(bundledPath)).toString('utf8');
const offline=async()=>{throw Error('Offline fixture');};
const hash=s=>createHash('sha256').update(s).digest('hex');
const absent='oz:test:unlisted-topic';
async function temp(t){const dir=await mkdtemp(join(tmpdir(),'oz-ms-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;}
test('approved catalog bytes, English inventory, and canonical eligibility are exact',async()=>{
  assert.equal(hash(body),CATALOG_SHA256);const graph=JSON.parse(body);
  assert.equal(graph.items.length,7625);assert.equal(graph.locale,'en');
  assert.ok(graph.items.every(x=>!x.adult&&!x.sourceEligibility?.adultRequired));
  const c=new Catalog({bundledPath,fetchImpl:offline});const s=await c.load();
  assert.equal(s.release,'OZ-MAINSTREAM-003');assert.equal(s.sha256,CATALOG_SHA256);assert.equal(c.get(absent),null);
});
test('a valid-looking but unapproved remote or self-checksummed cache cannot replace the approved catalog',async t=>{
  const dir=await temp(t),modified=body.replace('"locale":"en"','"locale":"en","unexpected":true');assert.notEqual(hash(modified),CATALOG_SHA256);
  await writeFile(join(dir,'mainstream.cache.json'),JSON.stringify({schemaVersion:1,url:CATALOG_URL,body:modified,sha256:hash(modified)}));
  const c=new Catalog({cacheDir:dir,bundledPath,fetchImpl:async()=>new Response(modified)});
  assert.equal((await c.load()).source,'bundled');assert.equal((await c.refresh()).error.code,'CATALOG_CHECKSUM_MISMATCH');assert.equal(c.status().sha256,CATALOG_SHA256);
  const empty=new Catalog({fetchImpl:async()=>new Response(modified)});await assert.rejects(empty.load(),{code:'CATALOG_UNAVAILABLE'});
});
test('legacy catalog configuration maps to the pinned URL without changing the installation identity',async t=>{
  const dataDir=await temp(t);
  const open=catalogUrl=>new AgentService({dataDir,bundleRoot:resolve('.'),catalogUrl,connect:false}).open();
  let service=await open('https://0pzhq.github.io/taxonomy/mainstream.json');
  try {
    assert.equal(service.catalog.status().url,CATALOG_URL);
    assert.equal(service.catalog.status().sha256,CATALOG_SHA256);
    const identity=service.store.data.installation.publicKey;
    await service.close();service=await open(CATALOG_URL);
    assert.equal(service.store.data.installation.publicKey,identity);
  } finally {await service.close();}
});
test('service rejects a noncanonical configured catalog URL before touching state',async t=>{
  const dir=await temp(t);
  await assert.rejects(new AgentService({dataDir:dir,bundleRoot:resolve('.'),catalogUrl:'https://example.test/catalog.json',connect:false}).open(),{code:'INVALID_CATALOG_URL'});
  await assert.rejects(readFile(join(dir,'state.enc')),{code:'ENOENT'});
});
test('restart retires unlisted saved participation while preserving eligible identity, keys and geography',async t=>{
  const dataDir=await temp(t),open=()=>new AgentService({dataDir,bundleRoot:resolve('.'),connect:false}).open();let service=await open();
  try{
    const persona=await service.createPersona({name:'Catalog migration fixture'});
    const topicId=service.catalog.search('chess',{limit:1})[0].id;
    const input={personaId:persona.id,topicId,geoMode:'none',participation:{mode:'VIRTUAL',roles:['learning'],relevants:[]}};
    const keep=await service.discovery.create(input),retire=await service.discovery.create(input);
    await assert.rejects(service.discovery.create({...input,topicId:absent}),{code:'TOPIC_NOT_FOUND'});
    await assert.rejects(service.discovery.create({...input,participation:{...input.participation,expression:{name:'Catalog migration fixture',personaBadges:[{topic:absent,title:'Fixture',outcome:'Fixture'}]}}}),{code:'TOPIC_NOT_FOUND'});
    const installation=service.store.data.installation.publicKey,identity=service.store.data.beacons[keep.id].identity.publicKey;
    await service.close();service=null;
    const disk=await new StateStore(dataDir).open();const row=disk.data.beacons[retire.id];row.topic={source:'semantic',key:absent,hash:hash(absent).slice(0,16),label:'Synthetic unlisted fixture'};await disk.save();await disk.close();
    service=await open();assert.equal(service.store.data.installation.publicKey,installation);assert.equal(service.store.data.beacons[keep.id].identity.publicKey,identity);
    assert.equal(service.discovery.get(keep.id).intended,true);assert.equal(service.discovery.get(retire.id).intended,false);
    assert.equal(service.store.data.beacons[retire.id].pendingWithdrawal.length,1);
    assert.ok(service.events().events.some(e=>e.type==='catalog.participation-retired'&&e.count===1));
    assert.equal(service.discovery.authorized(persona.id,{source:'semantic',key:absent,hash:hash(absent).slice(0,16)},service.store.data.beacons[retire.id].pendingWithdrawal[0]),false);
    assert.equal(service.transport.status().flatMap(r=>r.subscriptions||[]).some(r=>r.topic.endsWith(hash(absent).slice(0,16))),false);
  }finally{await service?.close();}
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {encode} from '../src/geo.mjs';
import {parseCoordinate,describeDiscoveryLink} from '../src/discovery-link.mjs';
import {encodePlaceToken,placeRoom} from '../src/place-link.mjs';

const exec=promisify(execFile);
const vectors=JSON.parse(await readFile(new URL('./fixtures/ozd2-vectors.json',import.meta.url),'utf8'));
const code=(work,expected,label)=>assert.throws(work,error=>error.code===expected&&Number.isInteger(error.status),label);

test('vectors: encode',()=>{
 for(const v of vectors.encode)assert.equal(encodePlaceToken(v.place,v.geohash),v.token,v.token);
});

test('vectors: valid tokens, cells and rooms',()=>{
 for(const v of vectors.valid){
  const r=parseCoordinate(v.token);
  assert.equal(r.version,2);assert.deepEqual(r.place,v.place,v.token);
  assert.deepEqual({geohash:r.geohash,precision:r.precision,center:r.center,bounds:r.bounds},v.geo);
  assert.equal(encode(r.center.latitude,r.center.longitude,r.precision),r.geohash);
  assert.deepEqual(placeRoom(r),v.room,v.token);
  assert.equal(parseCoordinate(v.url).token,v.token);
 }
});

test('vectors: invalid tokens and links',()=>{
 for(const v of vectors.invalid)code(()=>parseCoordinate(v.input),v.code,v.why);
 for(const v of vectors.links.valid)assert.equal(parseCoordinate(v.input).token,v.token,v.input);
 for(const v of vectors.links.invalid)code(()=>parseCoordinate(v.input),v.code,v.why);
});

test('CLI reads the three place types offline',async()=>{
 const env={...process.env,HTTPS_PROXY:'http://127.0.0.1:9',HTTP_PROXY:'http://127.0.0.1:9',OZ_AGENT_DATA_DIR:join(tmpdir(),'oz-no-such-dir-place-'+process.pid)};
 const run=async input=>JSON.parse((await exec(process.execPath,['--disable-warning=UNDICI-EHPA','src/cli.mjs','resolve-link',input],{env,timeout:20000})).stdout);
 const name=await run('ozd2.n-il-ta-tel-aviv.sv8');
 assert.deepEqual(name.place,{type:'name',country:'IL',region:'ta',name:'tel aviv'});
 assert.deepEqual(name.routes,[name.room.route,'/oz/geohash/sv8']);
 const region=await run('https://0pz.me/d/ozd2.r-il-ta.sv8');
 assert.equal(region.room.kind,'region');assert.equal(region.place.type,'region');
 const geo=await run('ozd2.g-il-ta-293397.sv8wr');
 assert.deepEqual(geo.room,{kind:'cell',cell:'sv8wr',route:'/oz/geohash/sv8wr'});assert.match(geo.note,/GeoNames id/);assert.equal(geo.place.geoId,293397);
 assert.deepEqual(geo.routes,['/oz/geohash/sv8','/oz/geohash/sv8w','/oz/geohash/sv8wr']);
 assert.deepEqual(describeDiscoveryLink(geo.token,null,{},geo.compatibility.agentRelease),geo);
 await assert.rejects(run('ozd2.x-il-ta.sv8'),error=>JSON.parse(error.stderr).error==='OZD_UNSUPPORTED_PLACE_TYPE');
});

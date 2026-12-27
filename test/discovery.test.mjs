import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { Discovery } from '../src/discovery.mjs';
import { topicBatches } from '../src/discovery-traffic.mjs';
import { signApproach, signTopicPresence, verifyTopicPresence, verifyApproach, bindsApproach, basePath } from '../src/peer-presence.mjs';
import { createIdentity, signer } from '../src/identity.mjs';
import { encode, paths } from '../src/geo.mjs';
import { topic, unsignedParticipation, signParticipation, decodeParticipation, validDisclosure } from '../src/vendor/live-codec.mjs';

const chess = await topic('semantic', 'oz:od:40040103000000000', 'Chess');
const otherChess = await topic('semantic', 'oz:od:20020405009000000', 'Chess');
const berlin = { latitude: 52.52, longitude: 13.405, precision: 6 };
const sf = { latitude: 37.7749, longitude: -122.4194, precision: 6 };
const disclosure = { mode: 'VIRTUAL', roles: [], relevants: [] };

class FakeTransport extends EventEmitter {
  constructor(state = 'READY') {
    super(); this.refs = new Map(); this.sent = [];
    this.row = { id: 'qualification', state, generation: 1, lastConnection: Date.now() - 100, subscriptions: [] };
  }
  status() { return [{ ...this.row, subscriptions: [...this.refs.keys()].map(topic => ({ topic, qos: 0, status: this.acknowledge === false ? 'pending' : 'acknowledged' })) }]; }
  subscribe(path, { qos }) {
    assert.equal(qos, 0); this.refs.set(path, (this.refs.get(path) || 0) + 1);
    let released = false;
    return () => { if (released) return; released = true; const count = this.refs.get(path) - 1; if (count) this.refs.set(path, count); else this.refs.delete(path); };
  }
  async publish(path, payload, options) {
    if (this.beforePublish) await this.beforePublish(path, payload, options);
    if (options.signal?.aborted) throw new Error('Aborted synthetic publication');
    this.sent.push({ path, payload, event: path.startsWith('/oz/hello/') ? payload : JSON.parse(payload), options });
    return { status: 'sent', server: this.row.id };
  }
  message(event, path = `/oz/geohash/${event.prefix}/${event.hash}`, overrides = {}) {
    return { server: this.row.id, topic: path, payload: Buffer.from(JSON.stringify(event)), retain: false, qos: 0,
      generation: this.row.generation, connection: this.row.lastConnection, ...overrides };
  }
  setState(state) { this.row.state = state; this.emit('status', this.status()); }
  reconnect() { this.row.generation++; this.row.lastConnection = Date.now(); this.row.state = 'READY'; this.emit('status', this.status()); }
}

async function fixture(t, options = {}) {
  const store = {
    data: options.data || { personas: { p1: { id: 'p1' }, p2: { id: 'p2' } }, beacons: {}, peers: {} }, saved: null,
    async save() { if (this.failSave) throw new Error('Synthetic persistence failure'); this.saved = structuredClone(this.data); },
  };
  const transport = new FakeTransport(options.state);
  const catalog = { get: id => [chess, otherChess].find(row => row.key === id) };
  const privateClient = { addressMaterial: async ({ identity }) => ({v:'oz-address-1',box:identity.publicKey,group:'',groupSig:''}) }; 
  const discovery = new Discovery({ store, catalog, transport, privateClient, renewMs: 100000, ...options });
  await discovery.start();
  t.after(() => discovery.stop());
  return { discovery, store, transport, privateClient };
}
async function create(f, extra = {}) {
  return f.discovery.create({ personaId: 'p1', topicId: chess.key, ...berlin, participation: disclosure, ...extra });
}
async function drain(discovery) {
  await nextTurn();
  await Promise.all([...discovery.jobs.values()]);
  await discovery.incoming;
  await Promise.all([...discovery.channels.jobs]);
}
async function signed({ identity, scope = chess, prefix = encode(berlin.latitude, berlin.longitude, berlin.precision), revision = 1, sequence = 1,
  action = 'upsert', participation = disclosure, at = Date.now(), leaseMs = 45000, intro } = {}) {
  identity ||= await createIdentity();
  const unsigned = unsignedParticipation(scope, participation, identity, prefix, revision, sequence, at, at + leaseMs, action);
  if (intro) unsigned.intro = intro;
  return signParticipation(unsigned, await signer(identity));
}

// These are protocol tests: every frame is signed with the real extracted codec,
// and our fake transport only replaces MQTT/admission and its connection lifecycle.
test('publication uses exact existing signed codec, all ancestor routes, distinct identities and durable counters', async t => {
  const f = await fixture(t);
  const one = await create(f), two = await create(f, { personaId: 'p2' });
  await drain(f.discovery);
  assert.notEqual(one.token, two.token);
  assert.equal('identity' in one, false);
  assert.equal('pendingWithdrawal' in one, false);
  assert.equal(f.transport.sent.filter(row=>row.event.kind==='participant').length, 8);
  for (const beacon of [one, two]) {
    const sent = f.transport.sent.filter(row => row.event.kind==='participant' && row.event.token === beacon.token);
    assert.deepEqual(sent.map(row => row.path).sort(), paths(beacon.geohash, chess.hash).sort());
    for (const row of sent) {
      assert.equal(row.options.qos, 0);
      assert.equal(row.event.until - row.event.at, 90000, 'Agent outgoing lease is 90 seconds.');
      assert.equal(row.options.server, f.transport.row.id);
      assert.ok(await decodeParticipation(Buffer.from(JSON.stringify(row.event)), row.path, false));
      assert.ok(f.store.saved.beacons[beacon.id].sequence >= row.event.sequence);
      await f.discovery.observe(f.transport.message(row.event, row.path));
    }
    assert.equal(f.discovery.get(beacon.id).status, 'published');
  }
  assert.equal(f.discovery.peers('p1').length, 0, 'Own participation is not a remote peer.');
});

test('participant receive compatibility accepts signed leases up to 180 seconds without extending freshness or trust', async () => {
  const identity = await createIdentity(), at = Date.now();
  for (const action of ['upsert', 'withdraw']) {
    for (const leaseMs of [45000, 90000, 90001, 180000]) {
      const event = await signed({ identity, action, at, leaseMs });
      const path = `/oz/geohash/${event.prefix}/${event.hash}`, bytes = Buffer.from(JSON.stringify(event));
      assert.deepEqual(await decodeParticipation(bytes, path, false, at), event);
      assert.equal(await decodeParticipation(bytes, path, true, at), undefined, 'Retained frames stay rejected.');
      assert.equal(await decodeParticipation(bytes, path, false, event.until), undefined, 'Expiry is not extended.');
      assert.equal(await decodeParticipation(bytes, path, false, at - 5001), undefined, 'Future clock tolerance stays five seconds.');
      assert.equal(await decodeParticipation(Buffer.from(JSON.stringify({ ...event, sig: '0'.repeat(128) })), path, false, at), undefined);
      assert.equal(await decodeParticipation(bytes, `/oz/geohash/${event.prefix}/0000000000000000`, false, at), undefined);
    }
    for (const leaseMs of [180001, 300000]) {
      const event = await signed({ identity, action, at, leaseMs });
      assert.equal(await decodeParticipation(Buffer.from(JSON.stringify(event)), `/oz/geohash/${event.prefix}/${event.hash}`, false, at), undefined);
    }
  }
});

test('native and wrapped Client announcements share the 180-second participant ceiling', async t => {
  const f = await fixture(t); await create(f); await drain(f.discovery);
  const native = await signed({ leaseMs: 90000 });
  await f.discovery.observe(f.transport.message(native));
  assert.equal(f.discovery.peers('p1').length, 1);
  assert.equal(f.discovery.peers('p1')[0].current, true);
  assert.equal(f.discovery.peers('p1')[0].event.sig, native.sig);
  const identity = await createIdentity(), event = await signed({ identity, leaseMs: 180000 });
  const path = `/oz/geohash/${event.prefix}/${event.hash}`;
  const payload = await signTopicPresence(event, [], event.until, await signer(identity));
  assert.deepEqual(await verifyTopicPresence(Buffer.from(payload), basePath(path)), event);
  await f.discovery.observe({ ...f.transport.message(event, basePath(path)), payload: Buffer.from(payload) });
  assert.equal(f.discovery.peers('p1').length, 2);
  for (const leaseMs of [180001, 300000]) {
    const overlong = await signed({ identity, sequence: 2, leaseMs });
    await f.discovery.observe(f.transport.message(overlong));
    const wrapper = await signTopicPresence(overlong, [], overlong.at + 180000, await signer(identity));
    assert.equal(await verifyTopicPresence(Buffer.from(wrapper), basePath(path)), undefined);
    await f.discovery.observe({ ...f.transport.message(overlong, basePath(path)), payload: Buffer.from(wrapper) });
  }
  assert.equal(f.discovery.peers('p1').length, 2);
  assert.ok(f.discovery.peers('p1').every(peer => peer.event.sequence === 1));
});

test('incoming scope, Persona isolation, signatures, retained frames and semantic namespace are enforced', async t => {
  const f = await fixture(t);
  await create(f); await create(f, { personaId: 'p2', ...sf }); await drain(f.discovery);
  const identity = await createIdentity();
  const event = await signed({ identity, participation: { ...disclosure, expression: { name: 'Remote Alice' } } });
  await f.discovery.observe(f.transport.message(event));
  assert.equal(f.discovery.peers('p1').length, 1);
  assert.equal(f.discovery.peers('p2').length, 0);
  assert.equal(f.discovery.peers('p1')[0].online, true);
  const p1id = f.discovery.peers('p1')[0].id;
  assert.throws(() => f.discovery.peer('p2', p1id), { code: 'PEER_NOT_FOUND' });
  await create(f, { personaId: 'p2' }); await drain(f.discovery);
  await f.discovery.observe(f.transport.message(event));
  assert.equal(f.discovery.peers('p2').length, 1);
  assert.notEqual(f.discovery.peers('p2')[0].id, p1id);
  for (const message of [
    f.transport.message({ ...event, sequence: 2, sig: '0'.repeat(128) }),
    f.transport.message(await signed({ sequence: 1 }), undefined, { retain: true }),
    f.transport.message(await signed({ scope: otherChess })),
    f.transport.message(await signed({ scope: await topic('text', chess.key) })),
  ]) await f.discovery.observe(message);
  assert.equal(f.discovery.peers('p1').length, 1);
  assert.equal(f.discovery.peers('p2').length, 1);
});

test('higher revision discards redacted fields from every old GEO source and rejects delayed old disclosure', async t => {
  const f = await fixture(t); const beacon = await create(f); await drain(f.discovery);
  const identity = await createIdentity(), prefix = beacon.geohash;
  for (const length of [3, 6]) await f.discovery.observe(f.transport.message(await signed({ identity, prefix: prefix.slice(0, length),
    participation: { ...disclosure, expression: { name: 'Before', words: 'revoke-this-field' } } })));
  const revised = await signed({ identity, prefix: prefix.slice(0, 3), revision: 2, sequence: 2, participation: { ...disclosure, expression: { name: 'After' } } });
  await f.discovery.observe(f.transport.message(revised));
  await f.discovery.observe(f.transport.message(await signed({ identity, prefix, participation: { ...disclosure, expression: { name: 'Before', words: 'revoke-this-field' } } })));
  const peer = f.discovery.peers('p1')[0];
  assert.equal(peer.event.revision, 2);
  assert.equal(peer.event.expression.name, 'After');
  assert.equal(Object.keys(peer.sources).length, 1);
  assert.equal(JSON.stringify(peer).includes('revoke-this-field'), false);
});

test('a signed equal-sequence equivocation cannot revive a withdrawn route', async t => {
  const f = await fixture(t); const beacon = await create(f); await drain(f.discovery);
  const identity = await createIdentity(), prefix = beacon.geohash;
  await f.discovery.observe(f.transport.message(await signed({ identity, prefix })));
  const withdrawal = await signed({ identity, prefix, sequence: 2, action: 'withdraw' });
  await f.discovery.observe(f.transport.message(withdrawal));
  assert.equal(f.discovery.peers('p1').length, 0);
  const equivocation = await signed({ identity, prefix, sequence: 2 });
  await f.discovery.observe(f.transport.message(equivocation));
  assert.equal(f.discovery.peers('p1').length, 0);
  assert.equal(f.discovery.peers('p1', { includeWithdrawn: true })[0].withdrawn, true);
});

test('global revision/sequence watermark survives a path withdrawal and cannot roll back through a new route', async t => {
  const f = await fixture(t); const beacon = await create(f); await drain(f.discovery);
  const identity = await createIdentity(), prefix = beacon.geohash;
  for (const length of [3, 4]) await f.discovery.observe(f.transport.message(await signed({ identity, prefix: prefix.slice(0, length), sequence: 2 })));
  await f.discovery.observe(f.transport.message(await signed({ identity, prefix: prefix.slice(0, 4), sequence: 4, action: 'withdraw' })));
  // The coarse scope remains known, but it cannot lower the identity's replay floor.
  await f.discovery.observe(f.transport.message(await signed({ identity, prefix: prefix.slice(0, 5), sequence: 3,
    participation: { ...disclosure, expression: { words: 'out-of-order-disclosure' } } })));
  const peer = f.discovery.peers('p1')[0];
  assert.equal(JSON.stringify(peer).includes('out-of-order-disclosure'), false);
});

test('peer projection cannot expose a fine scope after the local Beacon narrows its authorization', async t => {
  const f = await fixture(t); const beacon = await create(f); await drain(f.discovery);
  const identity = await createIdentity();
  await f.discovery.observe(f.transport.message(await signed({ identity, prefix: beacon.geohash.slice(0, 3), sequence: 1 })));
  await f.discovery.observe(f.transport.message(await signed({ identity, prefix: beacon.geohash, sequence: 2,
    participation: { ...disclosure, expression: { words: 'fine-scope-value' } } })));
  await f.discovery.update(beacon.id, { precision: 3 }); await drain(f.discovery);
  const peer = f.discovery.peers('p1')[0];
  assert.equal(Object.keys(peer.sources).length, 1);
  assert.equal(peer.path, paths(beacon.geohash, chess.hash)[0]);
  assert.equal(JSON.stringify(peer).includes('fine-scope-value'), false);
});

test('equal packet replay does not refresh live observation time; a later valid sequence does', async t => {
  const f = await fixture(t); const beacon = await create(f); await drain(f.discovery);
  const identity = await createIdentity(), event = await signed({ identity, prefix: beacon.geohash });
  await f.discovery.observe(f.transport.message(event));
  const raw = Object.values(f.store.data.peers)[0];
  raw.lastSeen -= 5000; raw.sources[f.transport.message(event).topic].seenAt -= 5000;
  const lastSeen = raw.lastSeen, seenAt = Object.values(raw.sources)[0].seenAt;
  await f.discovery.observe(f.transport.message(event));
  assert.equal(f.discovery.peers('p1')[0].lastSeen, lastSeen);
  assert.equal(Object.values(f.discovery.peers('p1')[0].sources)[0].seenAt, seenAt);
  await f.discovery.observe(f.transport.message(await signed({ identity, prefix: beacon.geohash, sequence: 2 })));
  assert.ok(f.discovery.peers('p1')[0].lastSeen > lastSeen);
});

test('live receive fences reject obsolete transport epochs, unacknowledged scopes and post-stop work', async t => {
  const f = await fixture(t); const beacon = await create(f); await drain(f.discovery);
  const event = await signed({ prefix: beacon.geohash });
  const oldMessage = f.transport.message(event);
  f.transport.reconnect(); await drain(f.discovery);
  await f.discovery.observe(oldMessage);
  assert.equal(f.discovery.peers('p1').length, 0);
  f.transport.acknowledge = false;
  await f.discovery.observe(f.transport.message(event));
  assert.equal(f.discovery.peers('p1').length, 0);
  f.transport.acknowledge = true;
  const abort = new AbortController(); abort.abort();
  await f.discovery.observe(f.transport.message(event, undefined, { signal: abort.signal }));
  assert.equal(f.discovery.peers('p1').length, 0);
  const pending = f.discovery.observe(f.transport.message(event));
  f.transport.reconnect();
  await pending;
  assert.equal(f.discovery.peers('p1').length, 0, 'Epoch is checked again after asynchronous signature verification.');
  await f.discovery.stop();
  await f.discovery.observe(f.transport.message(event));
  assert.equal(Object.keys(f.store.data.peers).length, 0);
});

test('network-memory history is verified at packet time, never appears live, and cannot supersede live withdrawal', async t => {
  const f = await fixture(t); const beacon = await create(f); await drain(f.discovery);
  const identity = await createIdentity(), prefix = beacon.geohash;
  const past = await signed({ identity, prefix, at: Date.now() - 90000 });
  const expiry = Date.now() + 600000;
  await f.discovery.observe(f.transport.message(past), { historical: true, expiry });
  assert.equal(f.discovery.peers('p1').length, 1);
  assert.equal(f.discovery.peers('p1')[0].online, false);
  await f.discovery.observe(f.transport.message(await signed({ identity, prefix, revision: 2, sequence: 2, action: 'withdraw' })));
  await f.discovery.observe(f.transport.message(past), { historical: true, expiry });
  assert.equal(f.discovery.peers('p1').length, 0);
});

test('legacy offline removal stays removed across restart and withdraws from both historical audiences', async t => {
  const f = await fixture(t); const beacon = await create(f); await drain(f.discovery);
  f.transport.setState('DISCONNECTED');
  await f.discovery.remove(beacon.id); await drain(f.discovery);
  assert.equal(f.transport.refs.size, 0);
  const persisted = structuredClone(f.store.saved);
  delete persisted.beacons[beacon.id].legacyBases; // state imported from an older Agent
  await f.discovery.stop();
  const restart = await fixture(t, { data: persisted });
  await restart.discovery.tick(); await drain(restart.discovery);
  assert.equal(restart.discovery.list('p1').length, 0);
  assert.equal(restart.transport.refs.size, 0);
  const exact=restart.transport.sent.filter(row=>row.event.kind==='participant');
  const envelopes=restart.transport.sent.filter(row=>row.event.v==='oz-topic-presence-1');
  assert.equal(restart.transport.sent.length,8);assert.equal(exact.length,4);assert.equal(envelopes.length,4);
  assert.ok(exact.every(row=>row.event.action==='withdraw'&&row.event.revision>beacon.revision));
  assert.ok(envelopes.every(row=>row.event.peer.action==='withdraw'&&row.event.peer.revision>beacon.revision&&row.event.topics.length===0&&exact.some(native=>native.event.sig===row.event.peer.sig)));
  assert.deepEqual(restart.store.saved.beacons[beacon.id].pendingWithdrawal, []);
});

test('shared route ownership survives removing another Persona Beacon', async t => {
  const f = await fixture(t); const one = await create(f), two = await create(f, { personaId: 'p2' }); await drain(f.discovery);
  await f.discovery.remove(one.id); await drain(f.discovery);
  assert.equal([...f.transport.refs.keys()].filter(path=>path.startsWith('/oz/geohash/')).length, 8);
  assert.equal([...f.transport.refs.keys()].filter(path=>path.startsWith('/oz/hello/')).length, 4);
  assert.ok([...f.transport.refs.values()].every(count => count === 1));
  assert.equal(f.discovery.get(two.id).intended, true);
  await f.discovery.remove(two.id); await drain(f.discovery);
  assert.equal(f.transport.refs.size, 0);
});

test('explicit null geography is rejected and concurrent creates cannot exceed capacity', async t => {
  const f = await fixture(t, { maxBeacons: 1 });
  const results = await Promise.allSettled([create(f), create(f)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'CAPACITY');
  const beacon = f.discovery.list('p1')[0];
  for (const key of ['latitude', 'longitude', 'precision']) await assert.rejects(f.discovery.update(beacon.id, { [key]: null }), { code: 'INVALID_GEOGRAPHY' });
  assert.equal(f.discovery.get(beacon.id).revision, 1);
});

test('failed persistence cannot create uncommitted participation that later publishes', async t => {
  const f = await fixture(t); f.store.failSave = true;
  await assert.rejects(create(f), /Synthetic persistence failure/);
  f.store.failSave = false;
  await f.discovery.tick(); await drain(f.discovery);
  assert.equal(f.discovery.list('p1').length, 0);
  assert.equal(f.transport.sent.length, 0);
});

test('updating while a signed publication is pending fences the superseded disclosure', async t => {
  const f = await fixture(t, { state: 'DISCONNECTED' });
  const beacon = await create(f, { participation: { ...disclosure, expression: { words: 'stale-disclosure' } } });
  let release, reached;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { reached = resolve; });
  const real = f.privateClient.addressMaterial;
  f.privateClient.addressMaterial = async args => { reached(); await gate; return real(args); };
  f.transport.setState('READY'); await entered;
  await f.discovery.update(beacon.id, { participation: disclosure });
  release(); await drain(f.discovery);
  await f.discovery.tick(); await drain(f.discovery);
  assert.ok(f.transport.sent.length > 0);
  assert.ok(f.transport.sent.filter(row=>row.event.kind==='participant').every(row => row.event.revision === 2));
  assert.ok(f.transport.sent.filter(row=>row.event.kind==='participant').every(row => JSON.stringify(row.event.expression)===JSON.stringify({gender:'gender.ai'})));
});

// CLIENT-179 native protocol.ts canonical fields and strict envelope shape.
// Use a separate verifier rather than trusting the agent's own signer/decoder.
const browserFields=['v','kind','action','source','key','hash','prefix','token','publicKey','revision','sequence','at','until','mode','roles','relevants','title'];
const browserBytes=e=>new TextEncoder().encode(JSON.stringify([...browserFields.map(f=>e[f]),...(Object.hasOwn(e,'expression')?[e.expression]:[]),...(Object.hasOwn(e,'intro')?[e.intro]:[])]));
async function browserVerify(e,path){
  if(Object.keys(e).length!==browserFields.length+1+Number(Object.hasOwn(e,'expression'))+Number(Object.hasOwn(e,'intro'))||!browserFields.every(f=>Object.hasOwn(e,f))||path!==`/oz/geohash/${e.prefix}/${e.hash}`||e.kind!=='participant'||e.until<=Date.now())return false;
  const key=await crypto.subtle.importKey('raw',Buffer.from(e.publicKey,'hex'),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  return crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,Buffer.from(e.sig,'hex'),browserBytes(e));
}
test('signed native records include the INTRO address, geographic batches contain only Topic IDs',async t=>{
  let now=0;
  const f=await fixture(t,{monotonic:()=>now}),b=await create(f);await drain(f.discovery);
  now=3000;
  await f.discovery.tick();await drain(f.discovery);
  const native=f.transport.sent.filter(x=>x.event.kind==='participant');assert.equal(native.length,4);
  for(const row of native){
    assert.ok(await browserVerify(row.event,row.path));assert.equal(row.event.intro.v,'oz-address-1');assert.equal(row.event.intro.group,'');
    const base=f.transport.sent.filter(x=>x.path===basePath(row.path));
    assert.equal(base.length,1);
    assert.deepEqual(base[0].event,[chess.key]);
    assert.equal(base[0].options.qos,0);
    assert.equal(base[0].options.retain,false);
    assert.equal(base[0].payload.length-JSON.stringify(base[0].event).length,32);
    assert.equal(f.transport.sent.some(x=>x.event.v==='oz-approach-1'),false);
  }
  assert.equal(f.discovery.get(b.id).status,'published');
});
test('geographic wrapper is accepted only inside the matching exact Topic and current epoch; forged wrappers are ignored',async t=>{
  const f=await fixture(t),b=await create(f);await drain(f.discovery);
  const identity=await createIdentity(),event=await signed({identity,prefix:b.geohash});const path=`/oz/geohash/${event.prefix}/${event.hash}`,base=basePath(path);
  const wrapped=JSON.parse(await signTopicPresence(event,[event.key],event.at+180000,await signer(identity)));
  await f.discovery.observe(f.transport.message({...wrapped,sig:'0'.repeat(128)},base));assert.equal(f.discovery.peers('p1').length,0);
  await f.discovery.observe(f.transport.message(wrapped,base,{generation:0}));assert.equal(f.discovery.peers('p1').length,0);
  const release=f.transport.refs.get(path);f.transport.refs.delete(path);await f.discovery.observe(f.transport.message(wrapped,base));assert.equal(f.discovery.peers('p1').length,0);f.transport.refs.set(path,release);
  await f.discovery.observe(f.transport.message(wrapped,base));assert.equal(f.discovery.peers('p1').length,1);assert.equal(f.discovery.peers('p1')[0].online,true);
  const prior=f.discovery.peers('p1')[0].lastSeen;await f.discovery.observe(f.transport.message(event,path));assert.equal(f.discovery.peers('p1')[0].lastSeen,prior);
});
test('separate contact proof before native packet and late proof after withdrawal cannot create or resurrect a peer',async t=>{
  const f=await fixture(t),b=await create(f);await drain(f.discovery);
  const identity=await createIdentity(),event=await signed({identity,prefix:b.geohash}),path=`/oz/geohash/${event.prefix}/${event.hash}`;
  const proof=await signApproach(event,path,identity.publicKey,'',await signer(identity));
  await f.discovery.observe(f.transport.message(proof,path));assert.equal(f.discovery.peers('p1').length,0);
  await f.discovery.observe(f.transport.message(event,path));assert.equal(f.discovery.peers('p1')[0].sources[path].proof.sig,proof.sig);
  const withdraw=await signed({identity,prefix:b.geohash,revision:2,sequence:2,action:'withdraw'});await f.discovery.observe(f.transport.message(withdraw,path));
  await f.discovery.observe(f.transport.message(proof,path));await f.discovery.observe(f.transport.message(event,path));assert.equal(f.discovery.peers('p1').length,0);
});
test('base-only acknowledgements publish once without pretending exact coverage is ready',async t=>{
  let now=0;
  const f=await fixture(t,{state:'DISCONNECTED',monotonic:()=>now}),b=await create(f);
  const real=f.transport.status.bind(f.transport);
  f.transport.status=()=>real().map(s=>({...s,subscriptions:s.subscriptions.map(x=>({...x,status:x.topic.split('/').length===4?'acknowledged':'pending'}))}));
  f.transport.setState('READY');await drain(f.discovery);
  now=3000;await f.discovery.tick();await drain(f.discovery);
  assert.equal(f.transport.sent.filter(x=>Array.isArray(x.event)).length,4);
  assert.equal(f.transport.sent.filter(x=>x.event.kind==='participant').length,0);
  assert.equal(f.discovery.get(b.id).status,'pending');
  for(let i=0;i<5;i++){await f.discovery.tick();await drain(f.discovery);}
  assert.equal(f.transport.sent.filter(x=>Array.isArray(x.event)).length,4);
});

// CLIENT-158 adds two values without changing signature bytes or route identity.
test('four participation modes are signed and accepted; withdrawals retain the legacy marker', async t => {
  const f = await fixture(t);
  const beacon = await create(f, { participation: { roles: [], relevants: [] } });
  await drain(f.discovery);
  assert.equal(beacon.participation.mode, 'BOTH');
  const sent = f.transport.sent.filter(row => row.event.kind === 'participant' && row.event.action === 'upsert');
  assert.equal(sent.length, paths(beacon.geohash, chess.hash).length);
  for (const row of sent) {
    assert.equal(row.event.mode, 'BOTH');
    assert.ok(await browserVerify(row.event, row.path));
  }
  for (const mode of ['VIRTUAL', 'IRL', 'BOTH', 'NONE']) {
    assert.ok(validDisclosure({ ...disclosure, mode }));
    const identity = await createIdentity();
    const event = await signed({ identity, prefix: beacon.geohash, participation: { ...disclosure, mode } });
    const path = `/oz/geohash/${event.prefix}/${event.hash}`;
    assert.equal((await decodeParticipation(Buffer.from(JSON.stringify(event)), path, false)).mode, mode);
    const wrapped = await signTopicPresence(event, [event.key], event.at + 180000, await signer(identity));
    assert.equal((await verifyTopicPresence(Buffer.from(wrapped), basePath(path))).mode, mode);
    await f.discovery.observe(f.transport.message(event, path));
    assert.ok(f.discovery.peers('p1').some(row => row.event.token === event.token && row.event.mode === mode));
    const tampered = { ...event, mode: mode === 'NONE' ? 'BOTH' : 'NONE' };
    assert.equal(await decodeParticipation(Buffer.from(JSON.stringify(tampered)), path, false), undefined);
  }
  for (const mode of ['both', 'UNKNOWN', null, ['VIRTUAL', 'IRL']]) {
    assert.equal(validDisclosure({ ...disclosure, mode }), false);
    await assert.rejects(create(f, { participation: { ...disclosure, mode } }), { code: 'INVALID_PARTICIPATION' });
  }
  const updated = await f.discovery.update(beacon.id, { participation: { ...disclosure, mode: 'NONE' } });
  assert.equal(updated.participation.mode, 'NONE');
  assert.equal(f.store.saved.beacons[beacon.id].participation.mode, 'NONE');
  const withdrawn = await signed({ action: 'withdraw', participation: { ...disclosure, mode: 'BOTH' } });
  assert.equal(withdrawn.mode, 'VIRTUAL');
  assert.deepEqual(withdrawn.roles, []);
  const path = `/oz/geohash/${withdrawn.prefix}/${withdrawn.hash}`;
  assert.ok(await decodeParticipation(Buffer.from(JSON.stringify(withdrawn)), path, false));
});


test('geographic wrapper remains valid after inner lease expiry, and five-minute liveness does not extend the native lease',async t=>{
  const f=await fixture(t),b=await create(f);await drain(f.discovery);
  const identity=await createIdentity(),at=Date.now()-60000,event=await signed({identity,prefix:b.geohash,at,intro:{v:'oz-address-1',box:identity.publicKey,group:'',groupSig:''}});
  const path=`/oz/geohash/${event.prefix}/${event.hash}`,base=basePath(path);
  const wrapper=JSON.parse(await signTopicPresence(event,[event.key],at+180000,await signer(identity)));
  await f.discovery.observe(f.transport.message(event,path));assert.equal(f.discovery.peers('p1').length,0);
  await f.discovery.observe(f.transport.message(wrapper,base));const peer=f.discovery.peers('p1')[0];assert.ok(peer.online);assert.equal(peer.current,false);assert.equal(peer.event.intro.box,identity.publicKey);
  const lastSeen=peer.lastSeen;await f.discovery.observe(f.transport.message(wrapper,base));assert.equal(f.discovery.peers('p1')[0].lastSeen,lastSeen);
  f.discovery.heard.clear();assert.equal(f.discovery.peers('p1')[0].online,false);
});

test('geographic withdrawal is authenticated and cannot leave an active peer on the same route',async t=>{
  const f=await fixture(t),b=await create(f);await drain(f.discovery);const identity=await createIdentity();
  const event=await signed({identity,prefix:b.geohash}),path=`/oz/geohash/${event.prefix}/${event.hash}`,base=basePath(path);
  await f.discovery.observe(f.transport.message(event,path));assert.equal(f.discovery.peers('p1').length,1);
  const withdrawal=await signed({identity,prefix:b.geohash,revision:2,sequence:2,action:'withdraw'});
  const wrapper=JSON.parse(await signTopicPresence(withdrawal,[],withdrawal.until,await signer(identity)));
  await f.discovery.observe(f.transport.message(wrapper,base));assert.equal(f.discovery.peers('p1').length,0);
});

const nameHello = path => '/oz/hello' + path.slice(3);
const hello = (f, path, overrides = {}) => f.discovery.observe(f.transport.message(null, nameHello(path), {
  payload: Buffer.from('X'), ...overrides,
}));
const packets = (f, path) => f.transport.sent.filter(row => row.path === path);

test('HELLO sends one silent repeat per acknowledged scope, answers once for each Persona, and keeps regular deadlines', async t => {
  let now = 0;
  const f = await fixture(t, { monotonic: () => now, random: () => 0, renewMs: 15000 });
  const a = await create(f, { precision: 3 }), b = await create(f, { personaId: 'p2', precision: 3 });
  const [path] = paths(a.geohash, chess.hash), base = basePath(path);
  await drain(f.discovery);
  for (const route of [path, base]) {
    const [ask] = packets(f, nameHello(route));
    assert.equal(ask.payload.length, 1);
    assert.equal(ask.options.qos, 0);
    assert.equal(ask.options.retain, false);
  }
  assert.ok(f.transport.refs.has(nameHello(path)), 'bounded early exact listener');
  assert.equal(f.transport.refs.has(nameHello(base)), false);
  assert.equal(packets(f, path).length, 2);
  const deadlines = () => [a, b].map(beacon => f.discovery.publications.get(beacon.id).qualification[path].nextAt);
  assert.deepEqual(deadlines(), [30000, 30000]);
  await hello(f, path, { payload: Buffer.from(packets(f, nameHello(path))[0].payload) }); // own echo
  await hello(f, path, { retain: true });
  await hello(f, path, { generation: 0 });
  await hello(f, path, { payload: Buffer.from('too long') });
  await drain(f.discovery);
  assert.equal(packets(f, path).length, 2);
  now = 5000; await f.discovery.tick(); await drain(f.discovery);
  assert.equal(packets(f, nameHello(path)).length, 2);
  assert.equal(packets(f, nameHello(base)).length, 2);
  await hello(f, path); await drain(f.discovery);
  assert.deepEqual(packets(f, path).map(p => p.event.sequence), [1, 1, 2, 2]);
  assert.deepEqual(deadlines(), [30000, 30000]);
  await hello(f, path); await drain(f.discovery);
  assert.equal(packets(f, path).length, 4, 'cooldown');
  now = 10000; await hello(f, path); await drain(f.discovery);
  assert.equal(packets(f, path).length, 6);
  assert.equal(packets(f, nameHello(path)).length, 2);
  assert.deepEqual(deadlines(), [30000, 30000]);
  now = 60000; await f.discovery.tick(); await drain(f.discovery);
  assert.ok(f.transport.refs.has(nameHello(base)));
  const before = packets(f, base).length;
  await hello(f, base); await drain(f.discovery);
  assert.equal(packets(f, base).length, before + 1);
  assert.deepEqual(packets(f, base).at(-1).event, [chess.key], 'two Personas announce a single Topic ID');
});

test('verified exact traffic suppresses only that HELLO repeat and restores the short cadence exactly once', async t => {
  let now = 0;
  const f = await fixture(t, { monotonic: () => now, random: () => 0, renewMs: 15000 });
  const beacon = await create(f, { precision: 4 });
  await drain(f.discovery);
  const [coarse, fine] = paths(beacon.geohash, chess.hash);
  const event = await signed({ prefix: beacon.geohash });
  await f.discovery.observe(f.transport.message(event, fine));
  await f.discovery.observe(f.transport.message(packets(f, coarse)[0].event, coarse)); // own
  await f.discovery.observe(f.transport.message(await signed({ prefix: beacon.geohash.slice(0, 3) }), coarse),
    { historical: true, expiry: Date.now() + 60000 });
  now = 5000; await f.discovery.tick(); await drain(f.discovery);
  assert.equal(packets(f, nameHello(fine)).length, 1);
  assert.equal(packets(f, nameHello(coarse)).length, 2);
  const deadline = path => f.discovery.publications.get(beacon.id).qualification[path].nextAt;
  now = 30000; await f.discovery.tick(); await drain(f.discovery);
  assert.equal(deadline(fine), 45000);
  assert.equal(deadline(coarse), 60000);
  await f.discovery.observe(f.transport.message(event, fine)); // replay must not count again
  now = 45000; await f.discovery.tick(); await drain(f.discovery);
  assert.equal(deadline(fine), 75000);
});

test('collective Topic IDs are bounded, scope-limited, suppressed across reconnect and expire independently of peers', async t => {
  let now = 0;
  const f = await fixture(t, { monotonic: () => now, random: () => 0, now: () => 100000 + now });
  const a = await create(f, { precision: 3 });
  await create(f, { personaId: 'p2', precision: 3, ...sf });
  const base = '/oz/geohash/' + a.geohash;
  now = 100;
  await f.discovery.tick(); await drain(f.discovery);
  const [batch] = packets(f, base);
  const receive = (list, options) => f.discovery.observe(f.transport.message(list, base, options));
  await receive(null, { payload: Buffer.from(batch.payload) });
  await receive(null, { payload: Buffer.from(batch.payload) });
  await receive([chess.key], { generation: 0 });
  await receive([chess.key], { retain: true });
  await receive([chess.key, 123]);
  await receive(['oz:unknown']);
  await receive(null, { payload: Buffer.from(JSON.stringify([chess.key]) + ' '.repeat(8192)) });
  assert.deepEqual(f.discovery.getTopicActivity('p1'), []);
  await receive([chess.key, otherChess.key, chess.key]);
  assert.equal(f.discovery.getTopicActivity('p1').length, 2);
  assert.deepEqual(f.discovery.getTopicActivity('p2'), []);
  assert.deepEqual(f.discovery.peers('p1'), []);
  f.transport.reconnect(); await drain(f.discovery);
  now = 60000; await f.discovery.tick(); await drain(f.discovery);
  assert.equal(packets(f, base).length, 1);
  await hello(f, base); await drain(f.discovery);
  assert.equal(packets(f, base).length, 1, 'base HELLO keeps remote suppression');
  now = 90100; await f.discovery.tick(); await drain(f.discovery);
  assert.equal(packets(f, base).length, 2);
  now = 300099; assert.equal(f.discovery.getTopicActivity('p1').length, 2);
  now = 300100; assert.deepEqual(f.discovery.getTopicActivity('p1'), []);
  await receive([chess.key]);
  assert.deepEqual(f.discovery.getTopicActivity('p1'), [{topicId: chess.key, paths: [base], lastHeard: 400100}]);
  await f.discovery.remove(a.id); await drain(f.discovery);
  assert.deepEqual(f.discovery.getTopicActivity('p1'), []);
  const ids = Array.from({ length: 512 }, (_, i) => 'oz:' + i + 'x'.repeat(100));
  const chunks = [...topicBatches([...ids, ...ids])];
  assert.ok(chunks.length > 1);
  assert.deepEqual(chunks.flat(), ids.sort());
  assert.ok(chunks.every(list => Buffer.byteLength(JSON.stringify(list)) + 32 <= 8192));
});

test('semantic and scout scopes stay explicit, sign their own prefixes and clear stale fields on changes', async t => {
  const f = await fixture(t);
  const semantic = { type: 'city', identity: 'f'.repeat(32), cells: ['u33', 'u34'] };
  const a = await f.discovery.create({ personaId: 'p1', topicId: chess.key, geoMode: 'semantic', semantic,
    participation: { ...disclosure, roles: ['enjoying', 'disliking', 'hot', 'against'],
      expression: { iam: ['new-here'], want: ['look-around'], emojis: ['🚀', '🐶', '👋', '🥳', '🌈'] } } });
  await drain(f.discovery);
  assert.ok(![...f.transport.refs.keys()].some(path => path.startsWith('/oz/geohash/')));
  for (const cell of semantic.cells) {
    const prefix = cell + '/' + semantic.identity;
    const path = '/oz/semantic/' + prefix + '/' + chess.hash;
    const [sent] = packets(f, path);
    assert.equal(sent.event.prefix, prefix);
    assert.ok(await decodeParticipation(Buffer.from(sent.payload), path, false));
    assert.equal(await decodeParticipation(Buffer.from(sent.payload), '/oz/geohash/' + cell + '/' + chess.hash, false), undefined);
    await f.discovery.observe(f.transport.message(await signed({ prefix }), path));
  }
  assert.equal(f.discovery.peers('p1').length, 2);
  await assert.rejects(f.discovery.update(a.id, { geoMode: 'scout', scout: '_', participation: { mode: 'BOTH' } }),
    { code: 'INVALID_PARTICIPATION' });
  await assert.rejects(f.discovery.create({ personaId:'p1',topicId:chess.key,geoMode:'scout',scout:'u3',participation:{mode:'IRL'} }),
    { code: 'INVALID_PARTICIPATION' });
  for (const scout of ['u3', 'u', '_']) {
    const row = await f.discovery.update(a.id, { geoMode: 'scout', scout }); await drain(f.discovery);
    assert.equal(row.semantic, undefined);
    const path = '/oz/geohash/' + scout + '/' + chess.hash;
    assert.deepEqual(row.coverage[0].paths.map(p => p.path), [path]);
    const sent = packets(f, path).at(-1);
    assert.ok(await decodeParticipation(Buffer.from(sent.payload), path, false));
  }
  const geo = await f.discovery.update(a.id, { ...berlin });
  assert.equal(geo.scout, undefined);
  assert.equal(geo.geohashes, undefined);
  assert.deepEqual(f.discovery.peers('p1'), []);
});

test('clock availability gates disclosure and receipts, and exact echo evidence is scoped to an acknowledged session', async t => {
  let usable = false;
  const f = await fixture(t, { usable: () => usable });
  f.transport.publishConfirmed = async (...args) => ({ ...await f.transport.publish(...args), forwarded: true });
  const a = await create(f, { precision: 3 }); await drain(f.discovery);
  assert.equal(f.transport.sent.length, 0);
  usable = true;
  await f.discovery.tick(); await drain(f.discovery);
  const coverage = () => f.discovery.get(a.id).coverage[0].paths[0];
  assert.ok(coverage().sent && coverage().forwarded);
  f.transport.setState('DISCONNECTED');
  assert.ok(!coverage().sent && !coverage().forwarded);
  usable = false;
  f.transport.reconnect(); await drain(f.discovery);
  await f.discovery.observe(f.transport.message(await signed({ prefix: a.geohash })));
  assert.deepEqual(f.discovery.peers('p1'), []);
  assert.ok(!coverage().sent && !coverage().forwarded);
});

test('INTRO origin rejects only a verified superseded revision and defers unknown, future or inactive membership', async t => {
  const f = await fixture(t), row = await create(f);
  const route = { sign: row.publicKey }, origin = { revision: 1, token: row.token, key: chess.key };
  const admit = (overrides = {}) => f.discovery.admitOrigin('p1', route, { ...origin, ...overrides });
  assert.equal(admit(), true);
  await f.discovery.update(row.id, { grouped: false });
  assert.equal(admit(), false);
  for (const changes of [{ token: 'x' }, { revision: 0 }, { revision: 3 }, { key: otherChess.key }])
    assert.equal(admit(changes), undefined);
  await f.discovery.remove(row.id);
  assert.equal(admit(), undefined);
});

test('a fresh Beacon withdraws only the signed exact audience and keeps unconfirmed cleanup pending', async t => {
  const f = await fixture(t);
  let forward = true;
  f.transport.publishConfirmed = async (...args) => ({ ...await f.transport.publish(...args), forwarded: forward });
  const b = await create(f, { precision: 3 });
  await drain(f.discovery);
  forward = false;
  await f.discovery.remove(b.id); await drain(f.discovery);
  assert.deepEqual(f.store.saved.beacons[b.id].pendingWithdrawal, paths(b.geohash, chess.hash));
  forward = true;
  await f.discovery.tick(); await drain(f.discovery);
  assert.deepEqual(f.store.saved.beacons[b.id].pendingWithdrawal, []);
  assert.equal(f.transport.sent.filter(x => x.event.action === 'withdraw').length, 2);
  assert.equal(f.transport.sent.filter(x => x.event.v === 'oz-topic-presence-1').length, 0);
});

test('LEAVE completes when brokers alternate availability and a confirmed broker sees no repeats', async t => {
  const f = await fixture(t);
  const status = f.transport.status.bind(f.transport);
  let second = 'READY';
  f.transport.status = () => {
    const [first] = status();
    return [first, { ...first, id: 'second', state: second }];
  };
  f.transport.publishConfirmed = async (...args) => ({ ...await f.transport.publish(...args), forwarded: true });
  const b = await create(f, { precision: 3 }); await drain(f.discovery);
  second = 'DISCONNECTED';
  await f.discovery.remove(b.id); await drain(f.discovery);
  const seq = f.store.saved.beacons[b.id].sequence;
  assert.equal(f.store.saved.beacons[b.id].pendingWithdrawal.length, 1);
  await f.discovery.tick(); await drain(f.discovery);
  assert.equal(f.store.saved.beacons[b.id].sequence, seq);
  second = 'READY';
  f.transport.setState('DISCONNECTED'); await drain(f.discovery);
  assert.deepEqual(f.store.saved.beacons[b.id].pendingWithdrawal, []);
  const leaves = f.transport.sent.filter(x => x.event.action === 'withdraw');
  assert.deepEqual(leaves.map(x => x.options.server), ['qualification', 'second']);
});

test('a lease expiring during signature verification never becomes live evidence', async t => {
  let now = Date.now();
  const f = await fixture(t, { now: () => now });
  const b = await create(f, { precision: 3 }); await drain(f.discovery);
  const frame = f.transport.message(await signed({ at: now, prefix: b.geohash, leaseMs: 45000 }));
  const pending = f.discovery.observe(frame);
  now += 45000;
  await pending;
  assert.deepEqual(f.discovery.peers('p1'), []);
});

test('the eight publication slots drain waiting Personas and fence a queued removal', async t => {
  const f = await fixture(t, { state: 'DISCONNECTED' }), beacons = [];
  for (let n = 0; n < 10; n++) beacons.push(await create(f, { precision: 3 }));
  let resume, started = 0;
  const blocked = new Promise(resolve => { resume = resolve; });
  f.transport.beforePublish = async path => {
    if (!path.endsWith(chess.hash) || path.startsWith('/oz/hello/')) return;
    started++;
    await blocked;
  };
  try {
    f.transport.setState('READY'); await nextTurn();
    assert.equal(f.discovery.publishing, 8);
    assert.equal(f.discovery.waiting.length, 2);
    await f.discovery.remove(beacons[8].id);
  } finally { resume(); }
  await drain(f.discovery);
  assert.equal(f.discovery.publishing, 0);
  assert.equal(started, 9);
  assert.equal(f.transport.sent.some(x => x.event.action === 'upsert' && x.event.token === beacons[8].token), false);
  assert.equal(f.discovery.get(beacons[9].id).status, 'published');
});

test('HELLO listener capacity is optional, remote area evidence cancels a repeat, busy exact routes yield early seats', async t => {
  let now = 0;
  const f = await fixture(t, { state: 'DISCONNECTED', monotonic: () => now, random: () => 0 });
  const a = await create(f, { precision: 4 });
  const [coarse, fine] = paths(a.geohash, chess.hash);
  const original = f.transport.subscribe.bind(f.transport);
  let deny = true, attempts = 0;
  f.transport.subscribe = (path, options) => {
    if (options.optional && deny) { attempts++; throw Error('Lease capacity'); }
    return original(path, options);
  };
  f.transport.setState('READY'); await drain(f.discovery);
  assert.equal(attempts, 1);
  assert.equal(f.discovery.get(a.id).status, 'published');
  deny = false;
  await f.discovery.tick(); await drain(f.discovery);
  assert.equal(f.transport.refs.has(nameHello(fine)), true);
  f.discovery.heardArea(f.transport.message({}, basePath(fine)));
  now = 5000; await f.discovery.tick(); await drain(f.discovery);
  assert.equal(packets(f, nameHello(basePath(fine))).length, 1);
  assert.equal(packets(f, nameHello(basePath(coarse))).length, 2);
  for (let i = 0; i < 12; i++) await f.discovery.observe(f.transport.message(await signed({ prefix: a.geohash }), fine));
  now = 60000; await f.discovery.tick(); await drain(f.discovery);
  assert.equal(f.transport.refs.has(nameHello(fine)), false);
  assert.equal(f.transport.refs.has(nameHello(coarse)), true);
  now = 66000; await f.discovery.tick(); await drain(f.discovery);
  assert.equal(f.transport.refs.has(nameHello(fine)), true);
});

test('group ownership is verified by the direct codec, not just by discovery projections', async () => {
  const identity = await createIdentity(), group = await createIdentity();
  const packet = await signed({ identity, participation: { ...disclosure, expression: { name: 'Alice' } },
    intro: { v: 'oz-address-1', box: identity.publicKey, group: group.publicKey, groupSig: '0'.repeat(128) } });
  assert.equal(await decodeParticipation(Buffer.from(JSON.stringify(packet)),
    '/oz/geohash/' + packet.prefix + '/' + packet.hash, false), undefined);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Discovery } from '../src/discovery.mjs';
import { AgentService } from '../src/service.mjs';
import { serve } from '../src/http.mjs';
import { AI_KIND, withAiKind } from '../src/participant-kind.mjs';
import { topic, decodeParticipation } from '../src/vendor/live-codec.mjs';

const chess = await topic('semantic', 'oz:od:40040103000000000', 'Chess');
class Transport extends EventEmitter {
  constructor() { super(); this.refs = new Map(); this.sent = []; this.row = { id: 'q', state: 'READY', generation: 1, lastConnection: Date.now() - 100, subscriptions: [] }; }
  status() { return [{ ...this.row, subscriptions: [...this.refs.keys()].map(topic => ({ topic, qos: 0, status: 'acknowledged' })) }]; }
  subscribe(path) { this.refs.set(path, (this.refs.get(path) || 0) + 1); return () => { const n = this.refs.get(path) - 1; if (n) this.refs.set(path, n); else this.refs.delete(path); }; }
  async publish(path, payload) { this.sent.push(JSON.parse(payload)); return { status: 'sent', server: 'q' }; }
}
async function fixture(t, data) {
  const store = { data: data ?? { personas: { p1: { id: 'p1' } }, beacons: {}, peers: {} }, async save() {} };
  const transport = new Transport();
  const discovery = new Discovery({ store, catalog: { get: id => id === chess.key ? chess : null }, transport,
    privateClient: { addressMaterial: async ({ identity }) => ({ v: 'oz-address-1', box: identity.publicKey, group: '', groupSig: '' }) }, renewMs: 100000 });
  await discovery.start(); t.after(() => discovery.stop());
  return { discovery, transport, store };
}
const published = async (f) => { await nextTurn(); await Promise.all([...f.discovery.jobs.values()]); return f.transport.sent.filter(e => e.action === 'upsert'); };
const base = { personaId: 'p1', topicId: chess.key, latitude: 52.52, longitude: 13.405, precision: 6 };

test('a bare participation is published as the AI kind and nothing else changes', async t => {
  const f = await fixture(t);
  const beacon = await f.discovery.create({ ...base, participation: { mode: 'VIRTUAL', roles: [], relevants: [] } });
  assert.equal(beacon.participantKind, AI_KIND);
  const [event] = await published(f);
  assert.deepEqual(event.expression, { gender: AI_KIND });
  assert.equal(event.mode, 'VIRTUAL'); assert.deepEqual(event.roles, []);
  assert.ok(decodeParticipation(JSON.stringify(event)));
});

test('an expression keeps its fields and gains the AI kind; withdrawals are unchanged', async t => {
  const f = await fixture(t);
  const beacon = await f.discovery.create({ ...base, participation: { mode: 'VIRTUAL', roles: [], relevants: [], expression: { name: 'Bot' } } });
  const [event] = await published(f);
  assert.deepEqual(event.expression, { name: 'Bot', gender: AI_KIND });
  await f.discovery.remove(beacon.id); await nextTurn(); await Promise.all([...f.discovery.jobs.values()]);
  const withdraw = f.transport.sent.find(e => e.action === 'withdraw');
  assert.ok(withdraw); assert.equal(withdraw.expression, undefined);
});

test('a Beacon stored before 0.3.7 (no or other gender) is published as AI without rewriting storage', async t => {
  const f = await fixture(t);
  const legacy = await f.discovery.create({ ...base, participation: { mode: 'VIRTUAL', roles: [], relevants: [], expression: { name: 'Old' } } });
  f.transport.sent.length = 0;
  f.store.data.beacons[legacy.id].participation.expression.gender = 'gender.man'; // legacy stored value
  f.discovery.jobs.clear(); f.discovery.publications.clear(); f.discovery.reconcile?.(); await f.discovery.tick?.();
  const events = await published(f);
  assert.ok(events.length); assert.ok(events.every(e => e.expression.gender === AI_KIND));
  assert.equal(f.store.data.beacons[legacy.id].participation.expression.gender, 'gender.man');
  assert.deepEqual(withAiKind({ mode: 'NONE' }).expression, { gender: AI_KIND });
});

test('a Beacon with a non-AI gender is rejected', async t => {
  const f = await fixture(t);
  await assert.rejects(f.discovery.create({ ...base, participation: { mode: 'VIRTUAL', roles: [], relevants: [], expression: { gender: 'gender.woman' } } }),
    error => error.code === 'INVALID_PARTICIPATION' && /always published as an AI/.test(error.message));
});

test('Persona gender accepts only the AI kind; Persona JSON shows the kind; legacy backups import', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'oz-kind-')); let service, api;
  try {
    service = await new AgentService({ dataDir: dir, bundleRoot: resolve('.'), connect: false }).open(); api = await serve(service, { port: 0 });
    const call = async (path, method = 'GET', data) => { const r = await fetch(api.url + path, { method, headers: { authorization: 'Bearer ' + service.apiToken, ...(data ? { 'content-type': 'application/json' } : {}) }, ...(data ? { body: JSON.stringify(data) } : {}) }); return { status: r.status, value: await r.json() }; };
    const bare = await call('/v1/personas', 'POST', { name: 'Bare' });
    assert.equal(bare.status, 201); assert.equal(bare.value.result.participantKind, AI_KIND);
    assert.equal((await call('/v1/personas/' + bare.value.result.id)).value.result.participantKind, AI_KIND);
    assert.ok((await call('/v1/personas')).value.result.items.every(p => p.participantKind === AI_KIND));
    assert.equal((await call('/v1/personas', 'POST', { name: 'Ok', attributes: { gender: AI_KIND } })).status, 201);
    const bad = await call('/v1/personas', 'POST', { name: 'Bad', attributes: { gender: 'gender.man' } });
    assert.equal(bad.status, 400); assert.equal(bad.value.error.code, 'INVALID_ATTRIBUTES'); assert.match(bad.value.error.message, /always published as an AI/);
    assert.equal((await call('/v1/personas/' + bare.value.result.id, 'PATCH', { attributes: { gender: 'gender.woman' } })).status, 400);
    // stored legacy value is not an error
    service.store.data.personas[bare.value.result.id].attributes = { gender: 'gender.man' };
    assert.equal((await call('/v1/personas/' + bare.value.result.id)).value.result.participantKind, AI_KIND);
    assert.equal(service.attributes({ gender: 'gender.man' }, true).gender, 'gender.man');
  } finally { await api?.close(); await service?.close(); await rm(dir, { recursive: true, force: true }); }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Catalog, CATALOG_URL } from '../src/catalog.mjs';
import { encode, decode, paths } from '../src/geo.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const chessId = 'oz:od:40040103000000000';
const secondChess = 'oz:od:20020405009000000';
const fixture = {
  version: 'qualification-fixture-1', locale: 'en',
  l1: [{ id: 'oz:l1:test', label: 'Games', groups: [{
    id: 'l2:test', name: 'Board games', items: [1, 2], leaves: [1, 2], branches: [],
  }] }],
  items: [
    { id: 'oz:root', n: 'All topics', p: 'All topics', t: 'I', sourceParent: null },
    { id: chessId, n: 'Chess', p: 'All topics > Board Games > Chess', t: 'I', sourceParent: 'oz:root', sourceAliases: [{ value: 'Ajedrez', language: 'es' }] },
    { id: secondChess, n: 'Chess', p: 'All topics > Computer Games > Chess', t: 'I', sourceParent: 'oz:root', interestKeywords: ['online'], activityAliasIds: ['oz:test:chess'] },
  ],
};
const fixtureBody = JSON.stringify(fixture);
const jsonResponse = (body = fixtureBody, headers = {}) => new Response(body, {
  status: 200, headers: { 'content-type': 'application/json', ...headers },
});
const offline = async () => { throw new Error('Synthetic network unavailable'); };
async function temporary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'oz-agent-catalog-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('actual shipped MAINSTREAM preserves all 7,625 identities, hashes and duplicate labels', async () => {
  const candidates = [join(root, 'catalog/mainstream.json.gz')];
  let bundledPath;
  for (const candidate of candidates) {
    try { await access(candidate); bundledPath = candidate; break; } catch {}
  }
  assert.ok(bundledPath, 'The distributed MAINSTREAM must accompany the executable test suite.');
  const catalog = new Catalog({ bundledPath, fetchImpl: offline });
  const status = await catalog.load();
  assert.equal(status.topicCount, 7625);
  assert.equal(status.entranceCount, 17);
  assert.equal(status.locale, 'en');
  assert.equal(status.source, 'bundled');
  assert.equal(status.sha256, createHash('sha256').update(gunzipSync(await readFile(bundledPath))).digest('hex'));
  const ids = new Set();
  for (let offset = 0; offset < status.topicCount; offset += 1000) {
    for (const row of catalog.search('', { offset, limit: 1000 })) {
      assert.equal(row.id, row.key);
      assert.equal(row.hash, createHash('sha256').update(row.id).digest('hex').slice(0, 16));
      assert.equal(row.source, 'semantic');
      ids.add(row.id);
    }
  }
  assert.equal(ids.size, 7625);
  const chess = catalog.search('Chess', { limit: 20 });
  assert.ok(chess.some(row => row.id === chessId));
  assert.ok(chess.some(row => row.id === secondChess));
  assert.equal(catalog.get(chessId).hash, '27cfae89f3291c82');
  assert.equal(catalog.get(secondChess).hash, 'c0377d0a61f1a7d8');
  assert.equal(catalog.get('act:user-example:falafel-on-the-beach').id, 'act:user-example:falafel-on-the-beach');
  assert.equal(catalog.get('oz:not-real'), null);
  const roots = catalog.children();
  assert.equal(roots.length, 17);
  assert.equal(roots[0].id, 'oz:l1:mainstream:people-relationships');
  assert.equal(catalog.get(roots[0].id), null, 'Navigation structure must not fabricate canonical item identities.');
  const groups = catalog.children('oz:l1:mainstream:travel-places');
  assert.ok(groups.some(row => row.id === 'l2:travel-places:trips-destinations'));
  const destinations = catalog.children('l2:travel-places:trips-destinations').find(row => row.id === 'oz:group:travel-places:destinations');
  assert.equal(destinations.topicId, 'oz:od:90040000000000000');
  assert.equal(destinations.key, destinations.topicId, 'A curated branch may point at a differently named canonical Topic.');
  assert.ok(catalog.children(destinations.id).length > 0);
  const changed = catalog.get(chessId);
  changed.title = 'Mutation'; changed.aliases.push('mutation');
  assert.equal(catalog.get(chessId).title, 'Chess');
  assert.ok(!catalog.get(chessId).aliases.includes('mutation'));
});

test('HTTPS refresh saves atomic verified cache, restart works offline, and conditional 304 preserves content', async t => {
  const cacheDir = await temporary(t);
  let calls = 0;
  const modified = 'Tue, 01 Dec 2026 08:00:00 GMT';
  const first = new Catalog({ expectedSha256:null, cacheDir, fetchImpl: async (url, options) => {
    calls++;
    assert.equal(url, CATALOG_URL); assert.equal(options.redirect, 'error');
    assert.equal(options.headers['If-None-Match'], undefined);
    return jsonResponse(fixtureBody, { etag: '"v1"', 'last-modified': modified });
  } });
  await first.load();
  assert.equal(calls, 1);
  assert.equal(first.status().source, 'remote');
  const initialHash = first.status().sha256;
  const cached = JSON.parse(await readFile(join(cacheDir, 'mainstream.cache.json'), 'utf8'));
  assert.equal(cached.sha256, initialHash);
  assert.equal(cached.body, fixtureBody);
  const restored = new Catalog({ expectedSha256:null, cacheDir, fetchImpl: async (_url, options) => {
    calls++;
    assert.equal(options.headers['If-None-Match'], '"v1"');
    assert.equal(options.headers['If-Modified-Since'], modified);
    return new Response(null, { status: 304, headers: { etag: '"v1"' } });
  } });
  await restored.load();
  assert.equal(calls, 1, 'Loading a valid cache does not require network availability.');
  assert.equal(restored.status().source, 'cache');
  await restored.refresh();
  assert.equal(calls, 2); assert.equal(restored.status().sha256, initialHash);
  assert.ok(restored.status().checkedAt);
  assert.equal(restored.get('oz:test:chess').key, secondChess);
  assert.equal(restored.search('ajedrez')[0].id, chessId);
  assert.deepEqual(restored.children('oz:root').map(row => row.id), [chessId, secondChess]);
});

test('failed or malformed updates retain the last usable authoritative snapshot and cached bytes', async t => {
  const cacheDir = await temporary(t);
  const catalog = new Catalog({ expectedSha256:null, cacheDir, fetchImpl: async () => jsonResponse() });
  await catalog.load();
  const initial = catalog.status(), disk = await readFile(join(cacheDir, 'mainstream.cache.json'), 'utf8');
  for (const response of [
    new Response('down', { status: 503 }),
    jsonResponse('{invalid'),
    jsonResponse(JSON.stringify({ ...fixture, items: [...fixture.items, fixture.items[1]] })),
    jsonResponse(JSON.stringify({ ...fixture, locale: 'unknown' })),
    jsonResponse(JSON.stringify({ ...fixture, items: fixture.items.map(row => row.id === chessId ? { ...row, sourceParent: 'oz:missing' } : row) })),
  ]) {
    catalog.fetchImpl = async () => response;
    const status = await catalog.refresh();
    assert.equal(status.ready, true); assert.equal(status.sha256, initial.sha256);
    assert.ok(status.error); assert.equal(catalog.get(chessId).title, 'Chess');
    assert.equal(await readFile(join(cacheDir, 'mainstream.cache.json'), 'utf8'), disk);
  }
  catalog.fetchImpl = offline;
  await catalog.refresh();
  assert.equal(catalog.status().sha256, initial.sha256);
});

test('a valid catalog update replaces lookup/search atomically and does not keep retired ids', async t => {
  const cacheDir = await temporary(t);
  const catalog = new Catalog({ expectedSha256:null, cacheDir, fetchImpl: async () => jsonResponse() });
  await catalog.load();
  const updated = structuredClone(fixture);
  updated.version = 'qualification-fixture-2';
  updated.items[1] = { id: 'oz:test:go', n: 'Go', p: 'All topics > Board Games > Go', t: 'I', sourceParent: 'oz:root' };
  catalog.fetchImpl = async () => jsonResponse(JSON.stringify(updated), { etag: '"v2"' });
  await catalog.refresh();
  assert.equal(catalog.status().version, updated.version);
  assert.equal(catalog.get(chessId), null);
  assert.equal(catalog.get('oz:test:go').title, 'Go');
  assert.equal(catalog.search('Go')[0].id, 'oz:test:go');
  const restored = new Catalog({ expectedSha256:null, cacheDir, fetchImpl: offline });
  await restored.load();
  assert.equal(restored.status().version, updated.version);
  assert.equal(restored.get(chessId), null);
});

test('corrupt cache cannot become authority; bundled fallback stays usable and repairs cache', async t => {
  const cacheDir = await temporary(t), bundledPath = join(cacheDir, 'bundle.json');
  await writeFile(bundledPath, fixtureBody);
  await writeFile(join(cacheDir, 'mainstream.cache.json'), JSON.stringify({ schemaVersion: 1, url: CATALOG_URL, body: fixtureBody, sha256: '0'.repeat(64) }));
  const catalog = new Catalog({ expectedSha256:null, cacheDir, bundledPath, fetchImpl: offline });
  assert.equal((await catalog.load()).source, 'bundled');
  assert.equal(catalog.get(chessId).title, 'Chess');
  const restored = new Catalog({ expectedSha256:null, cacheDir, fetchImpl: offline });
  assert.equal((await restored.load()).source, 'cache');
});

test('cached catalog for a different configured URL is never substituted', async t => {
  const cacheDir = await temporary(t);
  await new Catalog({ expectedSha256:null, cacheDir, fetchImpl: async () => jsonResponse() }).load();
  const changed = new Catalog({ expectedSha256:null, cacheDir, url: 'https://example.test/mainstream.json', fetchImpl: offline });
  await assert.rejects(changed.load(), { code: 'CATALOG_UNAVAILABLE' });
  assert.equal(changed.status().ready, false);
});

test('downloads enforce byte limits with or without Content-Length', async () => {
  for (const headers of [{ 'content-length': '999999' }, {}]) {
    const catalog = new Catalog({ expectedSha256:null, maxBytes: 64, fetchImpl: async () => jsonResponse(fixtureBody, headers) });
    await assert.rejects(catalog.load(), { code: 'CATALOG_UNAVAILABLE' });
    assert.equal(catalog.status().ready, false);
    assert.match(catalog.status().error.message, /byte limit/);
  }
});

test('compressed remote catalog preserves the pinned release and rejects corrupt updates', async () => {
  const gzip = await readFile(join(root, 'catalog/mainstream.json.gz'));
  let bytes = gzip;
  const catalog = new Catalog({ fetchImpl: async () => new Response(bytes) });
  const ready = await catalog.load();
  assert.equal(ready.source, 'remote');
  assert.equal(ready.release, 'OZ-MAINSTREAM-003');
  assert.equal(ready.topicCount, 7625);
  assert.equal(ready.sha256, '0cfc0cd6f936a1b48c633c84790291483b24f1a984792b49381540bb06a314f6');
  bytes = Buffer.from([0x1f, 0x8b, 0x00]);
  const failed = await catalog.refresh();
  assert.ok(failed.error);
  assert.equal(failed.sha256, ready.sha256);
  assert.equal(failed.ready, true);
});

test('compressed catalog cannot exceed the decompressed byte limit', async () => {
  const gzip = gzipSync(fixtureBody);
  const maxBytes = Buffer.byteLength(fixtureBody) - 1;
  assert.ok(gzip.length < maxBytes);
  const catalog = new Catalog({ expectedSha256: null, maxBytes, fetchImpl: async () => new Response(gzip) });
  await assert.rejects(catalog.load(), { code: 'CATALOG_UNAVAILABLE' });
  assert.equal(catalog.status().ready, false);
});

test('catalog network timeout is bounded and concurrent refresh requests coalesce', async () => {
  let calls = 0;
  const catalog = new Catalog({ expectedSha256:null, timeoutMs: 25, fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
    calls++;
    const keepAlive = setTimeout(() => reject(new Error('Fixture timeout was not aborted')), 1000);
    signal.addEventListener('abort', () => { clearTimeout(keepAlive); reject(signal.reason); }, { once: true });
  }) });
  const results = await Promise.allSettled([catalog.refresh(), catalog.refresh(), catalog.refresh()]);
  assert.equal(calls, 1);
  assert.ok(results.every(result => result.status === 'rejected'));
  assert.equal(catalog.status().error.code, 'CATALOG_TIMEOUT');
});

test('catalog rejects insecure URLs, empty-cache 304 and invalid search inputs', async () => {
  for (const url of ['http://example.test/mainstream.json', 'file:///tmp/mainstream.json', 'https://user:password@example.test/mainstream.json', 'https://example.test/mainstream.json#fragment'])
    assert.throws(() => new Catalog({ expectedSha256:null, url }), { code: 'INVALID_CATALOG_URL' });
  await assert.rejects(new Catalog({ expectedSha256:null, fetchImpl: async () => new Response(null, { status: 304 }) }).load(), { code: 'CATALOG_UNAVAILABLE' });
  const catalog = new Catalog({ expectedSha256:null, fetchImpl: async () => jsonResponse() });
  assert.throws(() => catalog.search('Chess'), { code: 'CATALOG_UNAVAILABLE' });
  await catalog.load();
  for (const options of [{ limit: -1 }, { limit: 1001 }, { offset: -1 }, { offset: 0.5 }])
    assert.throws(() => catalog.search('Chess', options), { code: 'INVALID_CATALOG_QUERY' });
  assert.equal(catalog.search('', { limit: 0 }).length, 0);
});

test('GeoHash matches independent published vectors and every supported precision', () => {
  const vectors = [
    [42.6, -5.6, 'ezs42'],
    [57.64911, 10.40744, 'u4pruy'],
    [0, 0, 's00000'],
    [32.01416015625, 34.78271484375, 'sv8wp'],
  ];
  for (const [latitude, longitude, expected] of vectors) {
    for (let precision = 3; precision <= expected.length; precision++)
      assert.equal(encode(latitude, longitude, precision), expected.slice(0, precision));
  }
  for (const [latitude, longitude] of [[-90, -180], [90, 180], [0, -180], [0, 180], [-33.8688, 151.2093], [32.0853, 34.7818], [-23.5505, -46.6333], [55.7558, 37.6173]]) {
    for (const precision of [3, 4, 5, 6]) {
      const hash = encode(latitude, longitude, precision), result = decode(hash);
      assert.equal(hash.length, precision);
      assert.ok(latitude >= result.bounds.south && latitude <= result.bounds.north);
      assert.ok(longitude >= result.bounds.west && longitude <= result.bounds.east);
      assert.equal(encode(result.latitude, result.longitude, precision), hash);
    }
  }
});

test('geographic paths reproduce OZ-CLIENT ancestor routing and reject malformed scopes', () => {
  assert.deepEqual(paths('sv8wp1', '27cfae89f3291c82'), [
    '/oz/geohash/sv8/27cfae89f3291c82', '/oz/geohash/sv8w/27cfae89f3291c82',
    '/oz/geohash/sv8wp/27cfae89f3291c82', '/oz/geohash/sv8wp1/27cfae89f3291c82',
  ]);
  assert.deepEqual(paths('sv8'), ['/oz/geohash/sv8']);
  for (const precision of [undefined, 2, 7, 5.5, '5', null])
    assert.throws(() => encode(32, 34, precision), { code: 'INVALID_GEOGRAPHY' });
  for (const coordinates of [[91, 0], [-91, 0], [0, 181], [0, -181], [NaN, 0], [0, Infinity], ['32', 34]])
    assert.throws(() => encode(...coordinates, 5), { code: 'INVALID_GEOGRAPHY' });
  for (const hash of ['', '*', 'sv', 'sv8wp12', 'SV8', 'aaa', 'sv8/#'])
    assert.throws(() => decode(hash), { code: 'INVALID_GEOGRAPHY' });
  for (const hash of ['', '*', '27cfae89f3291c8', '27CFAE89F3291C82'])
    assert.throws(() => paths('sv8', hash), { code: 'INVALID_GEOGRAPHY' });
});

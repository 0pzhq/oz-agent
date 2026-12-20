import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

export const CATALOG_URL = 'https://raw.githubusercontent.com/0pzhq/oz-agent/26c606c642f1e3075b94025d6eff52ec4fbd2bf5/catalog/mainstream.json.gz';
export const CATALOG_SHA256 = '0cfc0cd6f936a1b48c633c84790291483b24f1a984792b49381540bb06a314f6';
export const CATALOG_RELEASE = 'OZ-MAINSTREAM-003';
export const CATALOG_COUNT = 7625;
const ID = /^(?:oz|act|l2):[a-z0-9][a-z0-9:._/-]{0,190}$/;
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;
const text = value => typeof value === 'string' ? value : '';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const normalized = value => text(value).normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^\p{L}\p{N}:._/-]+/gu, ' ').trim();
const clone = value => value == null ? value : structuredClone(value);

function catalogError(message, code = 'INVALID_CATALOG') {
  const error = new Error(message);
  error.code = code;
  error.statusCode = code === 'INVALID_CATALOG_QUERY' ? 400 : 503;
  error.status = error.statusCode;
  return error;
}

function httpsURL(value) {
  let url;
  try { url = new URL(value); } catch { throw catalogError('Catalog URL must be a valid HTTPS URL.', 'INVALID_CATALOG_URL'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash)
    throw catalogError('Catalog URL must be HTTPS without credentials or a fragment.', 'INVALID_CATALOG_URL');
  return url.href;
}

function validateDocument(document) {
  if (!document || Array.isArray(document) || typeof document !== 'object' ||
      typeof document.version !== 'string' || !document.version || document.version.length > 256 ||
      document.locale !== 'en' ||
      !Array.isArray(document.items) || !document.items.length || document.items.length > 100000 ||
      !Array.isArray(document.l1) || !document.l1.length || document.l1.length > 256)
    throw catalogError('Expected the authoritative English MAINSTREAM schema: version, locale, l1 and items.');
  const ids = new Set();
  for (const item of document.items) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !ID.test(item.id) ||
        Buffer.byteLength(item.id) > 192 || ids.has(item.id) || item.adult === true || item.sourceEligibility?.adultRequired === true ||
        typeof item.n !== 'string' || !item.n.trim() || item.n.length > 4096 ||
        typeof item.p !== 'string' || item.p.length > 16384 ||
        (item.d !== undefined && (typeof item.d !== 'string' || item.d.length > 65536)))
      throw catalogError('MAINSTREAM contains an invalid or duplicate canonical Topic.');
    ids.add(item.id);
  }
  const parents = new Map();
  for (const item of document.items) {
    if (item.sourceParent != null) {
      if (typeof item.sourceParent !== 'string' || !ids.has(item.sourceParent) || item.sourceParent === item.id)
        throw catalogError(`Invalid source parent for ${item.id}.`);
      parents.set(item.id, item.sourceParent);
    }
    for (const field of ['interestKeywords', 'activityAliasIds']) {
      if (item[field] !== undefined && (!Array.isArray(item[field]) || item[field].some(value => typeof value !== 'string')))
        throw catalogError(`Invalid ${field} for ${item.id}.`);
    }
    if (item.sourceAliases !== undefined && (!Array.isArray(item.sourceAliases) || item.sourceAliases.some(alias => !alias || typeof alias.value !== 'string')))
      throw catalogError(`Invalid aliases for ${item.id}.`);
  }
  const complete = new Set();
  for (const item of document.items) {
    const seen = new Set();
    for (let id = item.id; id && !complete.has(id); id = parents.get(id)) {
      if (seen.has(id)) throw catalogError('MAINSTREAM source hierarchy contains a cycle.');
      seen.add(id);
    }
    for (const id of seen) complete.add(id);
  }
  const validIndex = index => Number.isInteger(index) && index >= 0 && index < document.items.length;
  const navigationIds = new Set();
  for (const root of document.l1) {
    if (!root || !ID.test(root.id) || navigationIds.has(root.id) || typeof root.label !== 'string' || !Array.isArray(root.groups))
      throw catalogError('Invalid MAINSTREAM top-level entrance.');
    navigationIds.add(root.id);
    for (const group of root.groups) {
      if (!group || !ID.test(group.id) || navigationIds.has(group.id) || typeof group.name !== 'string' ||
          !Array.isArray(group.items) || group.items.some(index => !validIndex(index)) ||
          !Array.isArray(group.leaves) || group.leaves.some(index => !validIndex(index)) || !Array.isArray(group.branches))
        throw catalogError('Invalid MAINSTREAM navigation group.');
      navigationIds.add(group.id);
      for (const branch of group.branches) {
        if (!branch || !ID.test(branch.id) || typeof branch.n !== 'string' ||
            !Array.isArray(branch.items) || branch.items.some(index => !validIndex(index)) ||
            (branch.topic != null && !validIndex(branch.topic)))
          throw catalogError('Invalid MAINSTREAM navigation branch or Topic reference.');
      }
    }
  }
  return document;
}

function makeIndex(document) {
  const rows = document.items.map(item => ({
    id: item.id, key: item.id, source: 'semantic', hash: sha256(item.id).slice(0, 16),
    kind: 'topic', canonical: true, topicId: item.id,
    title: item.n, label: item.displayLabel || item.n, description: item.d || '', path: item.p,
    sourceParent: item.sourceParent ?? null, type: item.t, group: item.g || '',
    adult: item.adult === true, disposition: item.disposition ?? null, treat: item.treat ?? null,
    retiredEditorial: item.retiredEditorial === true,
    aliases: [...new Set((item.sourceAliases ?? []).map(alias => alias.value))],
    aliasIds: [...(item.activityAliasIds ?? [])], keywords: [...(item.interestKeywords ?? [])],
    ...(Array.isArray(item.roles) ? { roles: [...item.roles] } : {}),
    ...(item.fac && typeof item.fac === 'object' ? { facets: clone(item.fac) } : {}),
  }));
  const byId = new Map(rows.map(row => [row.id, row])), aliases = new Map(), sourceChildren = new Map();
  // Reverse index for OZD1 links: hash -> every canonical Topic ID, so a collision stays detectable.
  const byHash = new Map();
  for (const row of rows) { const ids = byHash.get(row.hash); if (ids) ids.push(row.id); else byHash.set(row.hash, [row.id]); }
  for (const row of rows) {
    if (row.sourceParent) {
      if (!sourceChildren.has(row.sourceParent)) sourceChildren.set(row.sourceParent, []);
      sourceChildren.get(row.sourceParent).push(row.id);
    }
    for (const alias of row.aliasIds) {
      if (!ID.test(alias) || (byId.has(alias) && alias !== row.id) || (aliases.has(alias) && aliases.get(alias) !== row.id))
        throw catalogError(`Conflicting canonical alias ${alias}.`);
      aliases.set(alias, row.id);
    }
  }
  const navigation = new Map(), rootIds = [];
  const node = (id, title, kind, childIds, extra = {}) => ({
    id, title, label: title, kind, canonical: byId.has(id), topicId: byId.has(id) ? id : null,
    childIds: [...new Set(childIds)], ...extra,
  });
  for (const root of document.l1) {
    rootIds.push(root.id);
    navigation.set(root.id, node(root.id, root.label, 'category', root.groups.map(group => group.id), {
      description: root.desc || '', icon: root.icon || null,
    }));
    for (const group of root.groups) {
      const childIds = [...group.leaves.map(index => rows[index].id), ...group.branches.map(branch => branch.id)];
      navigation.set(group.id, node(group.id, group.name, 'group', childIds, { parentId: root.id }));
      for (const branch of group.branches) {
        const ids = branch.items.map(index => rows[index].id).filter(id => id !== branch.id);
        const existing = navigation.get(branch.id);
        navigation.set(branch.id, node(branch.id, branch.n, 'branch', [...(existing?.childIds ?? []), ...ids], {
          parentId: group.id, topicId: branch.topic == null ? null : rows[branch.topic].id,
        }));
      }
    }
  }
  const searchable = rows.map((row, order) => ({ row, order,
    title: normalized(row.title), label: normalized(row.label),
    aliases: row.aliases.map(normalized),
    haystack: normalized([row.id, row.title, row.label, row.description, row.path, row.group, ...row.aliases, ...row.keywords].join(' ')),
  }));
  return { rows, byId, byHash, aliases, sourceChildren, navigation, rootIds, searchable };
}

async function boundedRead(path, limit) {
  if ((await stat(path)).size > limit) throw catalogError('Catalog file exceeds the configured byte limit.');
  const buffer = await readFile(path);
  if (buffer.length > limit) throw catalogError('Catalog file exceeds the configured byte limit.');
  const bytes = path.endsWith('.gz') ? gunzipSync(buffer, { maxOutputLength: limit }) : buffer;
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

async function atomicWrite(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  let file;
  try {
    file = await open(temporary, 'wx', 0o600);
    await file.writeFile(value, 'utf8');
    await file.sync();
    await file.close(); file = null;
    await rename(temporary, path);
  } finally {
    await file?.close().catch(() => {});
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

/** Single authoritative MAINSTREAM JSON, with no MQTT catalog or package protocol. */
export class Catalog {
  constructor({ url = CATALOG_URL, cacheDir, bundledPath, fetchImpl = globalThis.fetch, maxBytes = DEFAULT_MAX_BYTES, timeoutMs = 15000, expectedSha256 = CATALOG_SHA256 } = {}) {
    this.url = httpsURL(url);
    this.expectedSha256 = expectedSha256;
    if (cacheDir !== undefined && (typeof cacheDir !== 'string' || !cacheDir)) throw catalogError('cacheDir must be a nonempty path.');
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 128 * 1024 * 1024) throw catalogError('Invalid catalog byte limit.');
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw catalogError('Invalid catalog timeout.');
    if (typeof fetchImpl !== 'function') throw catalogError('An HTTPS fetch implementation is required.');
    this.cacheDir = cacheDir; this.bundledPath = bundledPath; this.fetchImpl = fetchImpl;
    this.maxBytes = maxBytes; this.timeoutMs = timeoutMs;
    this.index = null; this.body = null; this.document = null; this.inFlight = null; this.loading = null;
    this.metadata = { source: null, etag: null, lastModified: null, fetchedAt: null, checkedAt: null, error: null, cacheError: null };
  }

  status() {
    return {
      ready: !!this.index, url: this.url, ...clone(this.metadata),
      version: this.document?.version ?? null, locale: this.document?.locale ?? null,
      topicCount: this.index?.rows.length ?? 0, entranceCount: this.index?.rootIds.length ?? 0,
      sha256: this.body === null ? null : sha256(this.body),
      release: this.expectedSha256 === CATALOG_SHA256 ? CATALOG_RELEASE : null,
    };
  }

  async load() {
    if (this.index) return this.status();
    if (this.loading) return this.loading;
    this.loading = this.#load().finally(() => { this.loading = null; });
    return this.loading;
  }

  async #load() {
    if (this.cacheDir) {
      try {
        const cached = JSON.parse(await boundedRead(join(this.cacheDir, 'mainstream.cache.json'), this.maxBytes * 2 + 65536));
        if (cached.schemaVersion !== 1 || cached.url !== this.url || typeof cached.body !== 'string' ||
            Buffer.byteLength(cached.body) > this.maxBytes || sha256(cached.body) !== cached.sha256)
          throw catalogError('Cached MAINSTREAM identity or checksum does not match.');
        this.#activate(cached.body, { source: 'cache', etag: text(cached.etag) || null,
          lastModified: text(cached.lastModified) || null, fetchedAt: cached.fetchedAt ?? null, checkedAt: cached.checkedAt ?? null });
        return this.status();
      } catch (error) {
        if (error.code !== 'ENOENT') this.metadata.cacheError = error.message;
      }
    }
    if (this.bundledPath) {
      try {
        this.#activate(await boundedRead(this.bundledPath, this.maxBytes), { source: 'bundled', etag: null, lastModified: null, fetchedAt: null, checkedAt: null });
        await this.#cache();
        return this.status();
      } catch (error) { this.metadata.cacheError = error.message; }
    }
    return this.refresh();
  }

  #activate(body, metadata) {
    if (Buffer.byteLength(body) > this.maxBytes) throw catalogError('MAINSTREAM exceeds the configured byte limit.');
    if (this.expectedSha256 !== null && sha256(body) !== this.expectedSha256) throw catalogError('Catalog checksum is not the approved release.', 'CATALOG_CHECKSUM_MISMATCH');
    const document = validateDocument(JSON.parse(body));
    if (this.expectedSha256 === CATALOG_SHA256 && document.items.length !== CATALOG_COUNT) throw catalogError('Unexpected catalog inventory.');
    const index = makeIndex(document);
    // Swap only after parsing, graph validation and all indexes have succeeded.
    this.document = document; this.index = index; this.body = body;
    this.metadata = { ...this.metadata, ...metadata, error: null };
  }

  async #cache() {
    if (!this.cacheDir || this.body === null) return;
    try {
      await mkdir(this.cacheDir, { recursive: true, mode: 0o700 });
      await atomicWrite(join(this.cacheDir, 'mainstream.cache.json'), JSON.stringify({
        schemaVersion: 1, url: this.url, sha256: sha256(this.body), body: this.body,
        etag: this.metadata.etag, lastModified: this.metadata.lastModified,
        fetchedAt: this.metadata.fetchedAt, checkedAt: this.metadata.checkedAt,
      }));
      this.metadata.cacheError = null;
    } catch (error) {
      this.metadata.cacheError = error.message;
    }
  }

  async refresh() {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.#refresh().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  async #refresh() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Catalog download timed out.')), this.timeoutMs);
    timer.unref?.();
    let reader;
    try {
      const headers = { Accept: 'application/json' };
      if (this.index && this.metadata.etag) headers['If-None-Match'] = this.metadata.etag;
      if (this.index && this.metadata.lastModified) headers['If-Modified-Since'] = this.metadata.lastModified;
      const response = await this.fetchImpl(this.url, { method: 'GET', headers, signal: controller.signal, redirect: 'error' });
      const checkedAt = new Date().toISOString();
      if (response.status === 304) {
        if (!this.index) throw catalogError('Server returned 304 without a usable cached MAINSTREAM.');
        this.metadata = { ...this.metadata, checkedAt, error: null,
          etag: response.headers.get('etag') || this.metadata.etag,
          lastModified: response.headers.get('last-modified') || this.metadata.lastModified };
        await this.#cache();
        return this.status();
      }
      if (!response.ok) throw catalogError(`MAINSTREAM download returned HTTP ${response.status}.`, 'CATALOG_HTTP_ERROR');
      const length = response.headers.get('content-length');
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > this.maxBytes))
        throw catalogError('MAINSTREAM download exceeds the configured byte limit.');
      if (!response.body) throw catalogError('MAINSTREAM download has no body.');
      reader = response.body.getReader();
      const parts = []; let bytes = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > this.maxBytes) throw catalogError('MAINSTREAM download exceeds the configured byte limit.');
        parts.push(Buffer.from(value));
      }
      const downloaded = Buffer.concat(parts, bytes);
      // The immutable release snapshot is gzip-compressed. Bound both the
      // transfer and decompressed bytes before validating the pinned digest.
      const content = downloaded.length >= 2 && downloaded[0] === 0x1f && downloaded[1] === 0x8b
        ? gunzipSync(downloaded, { maxOutputLength: this.maxBytes }) : downloaded;
      const body = new TextDecoder('utf-8', { fatal: true }).decode(content);
      this.#activate(body, { source: 'remote', etag: response.headers.get('etag'), lastModified: response.headers.get('last-modified'), fetchedAt: checkedAt, checkedAt });
      await this.#cache();
      return this.status();
    } catch (error) {
      this.metadata.error = { code: error.code || (controller.signal.aborted ? 'CATALOG_TIMEOUT' : 'CATALOG_REFRESH_FAILED'), message: error.message };
      this.metadata.checkedAt = new Date().toISOString();
      if (!this.index) throw catalogError(`No usable MAINSTREAM catalog: ${error.message}`, 'CATALOG_UNAVAILABLE');
      return this.status();
    } finally {
      clearTimeout(timer);
      await reader?.cancel().catch(() => {});
    }
  }

  #requireReady() {
    if (!this.index) throw catalogError('MAINSTREAM has not been loaded.', 'CATALOG_UNAVAILABLE');
  }

  get(id) {
    this.#requireReady();
    if (typeof id !== 'string') return null;
    const canonical = this.index.aliases.get(id) ?? id;
    return clone(this.index.byId.get(canonical) ?? null);
  }

  /** Canonical Topic IDs whose 16-hex Topic hash equals `hash`. Uses the prebuilt index; never scans. */
  topicIdsByHash(hash) {
    this.#requireReady();
    return [...(this.index.byHash.get(hash) ?? [])];
  }

  search(query = '', { limit = 30, offset = 0 } = {}) {
    this.#requireReady();
    if (typeof query !== 'string' || query.length > 4096 || !Number.isInteger(limit) || limit < 0 || limit > 1000 ||
        !Number.isSafeInteger(offset) || offset < 0)
      throw catalogError('Search requires a query up to 4096 characters, limit 0–1000 and a nonnegative offset.', 'INVALID_CATALOG_QUERY');
    const q = normalized(query), terms = q.split(' ').filter(Boolean);
    if (!terms.length) return clone(this.index.rows.slice(offset, offset + limit));
    const matches = [];
    for (const entry of this.index.searchable) {
      if (!terms.every(term => entry.haystack.includes(term))) continue;
      const score = entry.row.id === query ? 100 : entry.title === q || entry.label === q ? 90 :
        entry.aliases.includes(q) ? 80 : entry.title.startsWith(q) ? 70 : entry.title.includes(q) ? 60 : 10;
      matches.push({ entry, score });
    }
    matches.sort((a, b) => b.score - a.score || a.entry.order - b.entry.order);
    return clone(matches.slice(offset, offset + limit).map(match => match.entry.row));
  }

  children(id) {
    this.#requireReady();
    const index = this.index;
    const canonical = typeof id === 'string' ? index.aliases.get(id) ?? id : id;
    const selected = canonical === undefined || canonical === null || canonical === '' ? index.rootIds :
      index.navigation.get(canonical)?.childIds ?? index.sourceChildren.get(canonical) ?? [];
    return selected.map(childId => {
      const navigation = index.navigation.get(childId);
      const topic = index.byId.get(navigation?.topicId ?? childId);
      if (!navigation) return clone(topic);
      return clone({ ...topic, ...navigation, childCount: navigation.childIds.length });
    }).filter(Boolean);
  }
}

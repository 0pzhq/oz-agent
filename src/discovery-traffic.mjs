// Geographic Topic IDs are intentionally anonymous. They can suppress a repeat
// on their own broker and route, but can never establish presence or an address.
import { randomBytes } from 'node:crypto';
import { parseRoute } from './geo.mjs';
import { basePath, physicalBase } from './peer-presence.mjs';

const EXPIRE = 300_000, SUPPRESS = 90_000, HELLO_GAP = 5_000;
const WARMUP = 60_000, BUSY = 12, SEAT_LIMIT = 80;
const helloPath = path => '/oz/hello' + path.slice(3);
const routeKey = (server, path) => server + ':' + path;
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 128;
const decoder = new TextDecoder('utf-8', { fatal: true });

// A fresh, random 32-character JSON whitespace suffix distinguishes the
// sender's own echo from simultaneous, otherwise identical lists.
function marker() {
  let text = '';
  for (const n of randomBytes(8))
    for (const offset of [6, 4, 2, 0]) text += ' \r\n\t'[(n >> offset) & 3];
  return text;
}
export function* topicBatches(ids) {
  let size = 2 + 32, batch = [];
  for (const id of [...new Set(ids)].filter(validId).sort()) {
    const bytes = Buffer.byteLength(JSON.stringify(id));
    if (size + bytes + 1 > 8192) {
      yield batch;
      size = 2 + 32;
      batch = [];
    }
    size += bytes + (batch.length ? 1 : 0);
    batch.push(id);
  }
  if (batch.length) yield batch;
}

export class DiscoveryTraffic {
  constructor(discovery, random = Math.random) {
    this.d = discovery;
    this.random = random;
    this.routes = new Map();
    this.remote = new Map();
    this.jobs = new Set();
    this.sending = 0;
    this.lastPrune = -Infinity;
  }

  async clear() {
    clearTimeout(this.timer);
    for (const route of this.routes.values()) this.release(route);
    this.routes.clear();
    this.remote.clear();
    await Promise.allSettled([...this.jobs]);
  }
  release(route) {
    route.seat?.release();
    route.abort.abort();
  }
  track(job) {
    this.jobs.add(job);
    const done = () => this.jobs.delete(job);
    job.then(done, done);
  }
  current(route) {
    return !route.abort.signal.aborted && !!this.d.receipt(route);
  }
  submit(route, path, payload) {
    return this.d.transport.publish(path, payload, {
      server: route.server, qos: 0, retain: false, timeoutMs: 4000, signal: route.abort.signal,
    });
  }

  // Each actor's revision is rechecked immediately before disclosing its ID.
  // Reconciliation replaces the candidates whenever a Beacon changes.
  eligible(row) {
    return row.intended && this.d.store.data.beacons[row.id] === row &&
      !this.d.pendingWrites.has(row.id) && this.d.eligible(row);
  }
  requested(row, server, path) {
    return this.routes.get(routeKey(server, path))?.answers.has(row.id);
  }
  begin(row, server, path, regular) {
    const route = this.routes.get(routeKey(server, path));
    route?.answers.delete(row.id);
    if (!regular) return;
    return this.d.traffic.renewal(this.d.renewMs, {
      heardOthers: !!route?.heard.delete(row.id),
      maxIntervalMs: Math.max(1, this.d.leaseMs - Math.min(this.d.renewMs, this.d.leaseMs / 3)),
    });
  }
  remoteArea(message) {
    const route = this.routes.get(routeKey(message.server, message.topic));
    if (route && !route.exact && this.current(route)) this.heard(route);
  }
  remoteParticipant(message) {
    const route = this.routes.get(routeKey(message.server, message.topic));
    if (!route?.exact || !this.current(route)) return;
    this.heard(route);
    for (const row of route.rows) route.heard.add(row.id);
  }
  heard(route) {
    route.askAt = Infinity;
    route.packets.push(this.d.monotonic());
    if (route.packets.length > BUSY) route.packets.shift();
  }
  receive(message) {
    const hello = message.topic.startsWith('/oz/hello/');
    const path = hello ? '/oz' + message.topic.slice(9) : message.topic;
    const route = this.routes.get(routeKey(message.server, path));
    if (!route || !this.current(route) || !route.rows.some(row => this.eligible(row))) return;
    if (hello) return this.answer(route, message.payload);
    if (route.exact || message.payload[0] !== 91 || message.payload.length > 8192) return;
    let text, ids;
    try {
      text = decoder.decode(message.payload);
      ids = JSON.parse(text);
    } catch { return; }
    if (!Array.isArray(ids) || !ids.length || !ids.every(validId)) return;
    const now = this.d.monotonic(), stamp = this.d.now();
    if (route.echoes.get(text) > now) return;
    this.heard(route);
    for (const id of new Set(ids)) {
      if (this.d.catalog.get(id)?.key !== id) continue;
      const key = route.key + ':' + id;
      if (this.remote.size >= 50_000 && !this.remote.has(key)) continue;
      this.remote.set(key, { path, id, time: now, stamp });
    }
  }
  snapshot(allowed) {
    const topics = new Map(), now = this.d.monotonic();
    for (const { path, id, time, stamp } of this.remote.values()) {
      if (!allowed.has(path) || now - time >= EXPIRE || this.d.catalog.get(id)?.key !== id) continue;
      const row = topics.get(id) ?? { topicId: id, lastHeard: stamp, paths: [] };
      row.lastHeard = Math.max(row.lastHeard, stamp);
      if (!row.paths.includes(path)) row.paths.push(path);
      topics.set(id, row);
    }
    return [...topics.values()].sort((a, b) => b.lastHeard - a.lastHeard || a.topicId.localeCompare(b.topicId));
  }

  // Discovery requests acquire no extra subscription. Only eligible publishers
  // listen for them, and optional HELLO leases yield to real Topic subscriptions.
  async ask(route, now) {
    if (route.attempting || route.askAt > now) return;
    route.attempting = true;
    const char = String.fromCharCode(33 + Math.floor(this.random() * 94));
    route.own.set(char, now + 10_000);
    route.askAt = now + HELLO_GAP;
    try {
      const result = await this.submit(route, helloPath(route.topic), char);
      if (result?.status !== 'sent') throw Error('HELLO was not submitted');
      if (++route.sent >= 2) route.askAt = Infinity;
    } catch {
      if (++route.failures >= 3) route.askAt = Infinity;
    } finally { route.attempting = false; }
  }
  answer(route, payload) {
    const seat = route.seat, now = this.d.monotonic();
    if (!seat || payload.length !== 1) return;
    const char = String.fromCharCode(payload[0]);
    if (route.own.get(char) > now) { route.own.delete(char); return; }
    if (now - seat.last < HELLO_GAP) return;
    seat.last = now;
    seat.answers++;
    if (route.exact) {
      for (const row of route.rows) if (this.eligible(row)) route.answers.add(row.id);
    } else {
      for (const id of route.due.keys()) route.due.set(id, now);
      this.d.emit('areaHello', { server: route.server, path: route.topic,
        generation: route.generation, connection: route.connection });
    }
    void this.d.tick();
  }
  listen(route, now, budget) {
    const seat = route.seat, early = now - route.start < WARMUP;
    const busy = route.packets.length >= BUSY && now - route.packets[0] < WARMUP;
    if (seat) {
      if (seat.early && !early && !busy) { seat.early = false; seat.joined = now; }
      if (!early && busy && (seat.early || (seat.answers >= 2 && now - seat.joined >= 600_000))) {
        seat.release();
        route.seat = undefined;
      }
    } else if (budget.left && !busy && (!early || (route.exact && budget.early < SEAT_LIMIT))) {
      try {
        const release = this.d.transport.subscribe(helloPath(route.topic), {
          server: route.server, owner: 'geo-hello', qos: 0,
          optional: () => { if (route.seat?.release === release) route.seat = undefined; },
        });
        route.seat = { release, early, joined: now, answers: 0, last: -Infinity };
        budget.left--;
        if (early) budget.early++;
      } catch { budget.left = 0; }
    }
  }

  async batches(route, now) {
    route.sending = true;
    this.sending++;
    try {
      const due = [...route.due].filter(([, at]) => at <= now).map(([id]) => id);
      for (const batch of topicBatches(due)) {
        if (!this.current(route)) return;
        const ids = [];
        for (const id of batch) {
          if (!route.rows.some(row => row.topic.key === id && this.eligible(row))) continue;
          const last = this.remote.get(route.key + ':' + id);
          if (last && now - last.time < SUPPRESS) {
            route.due.set(id, last.time + SUPPRESS + this.random() * 3000);
          } else ids.push(id);
        }
        if (!ids.length) continue;
        const text = JSON.stringify(ids) + marker();
        route.echoes.set(text, now + EXPIRE);
        let interval;
        try {
          const result = await this.submit(route, route.topic, text);
          if (result?.status !== 'sent') throw Error('Topic batch was not submitted');
          interval = this.d.traffic.interval(30_000);
        } catch { interval = 3000; }
        for (const id of ids) if (route.due.has(id)) route.due.set(id, this.d.monotonic() + interval);
      }
    } finally {
      route.sending = false;
      this.sending--;
      this.d.onStatus();
    }
  }

  reconcile(servers, rows) {
    const wanted = new Map(), active = new Set(), now = this.d.monotonic();
    const add = (path, row) => {
      if (!wanted.has(path)) wanted.set(path, []);
      wanted.get(path).push(row);
    };
    for (const [row, paths] of rows) for (const path of paths) {
      add(path, row);
      if (physicalBase(basePath(path))) add(basePath(path), row);
    }
    const freshBases = new Set();
    const prune = now - this.lastPrune >= 1000;
    for (const [key, item] of this.remote) {
      if (!wanted.has(item.path) || now - item.time >= EXPIRE) this.remote.delete(key);
      else freshBases.add(item.path);
    }
    let wake = Infinity;
    for (const server of servers) {
      const budget = { left: SEAT_LIMIT, early: 0 };
      for (const route of this.routes.values())
        if (route.server === server.id && route.seat?.early) budget.early++;
      for (const { topic, status } of server.subscriptions) {
        const owners = wanted.get(topic);
        if (!owners || status !== 'acknowledged') continue;
        const key = routeKey(server.id, topic);
        active.add(key);
        let route = this.routes.get(key);
        if (route?.generation !== server.generation || route?.connection !== server.lastConnection || !route) {
          if (route) this.release(route);
          const exact = !!parseRoute(topic)?.topicHash;
          route = { key, topic, exact, server: server.id, generation: server.generation, connection: server.lastConnection,
            abort: new AbortController(), start: now, askAt: freshBases.has(topic) ? Infinity : now,
            sent: 0, failures: 0, packets: [], own: new Map(), echoes: new Map(), due: new Map(),
            heard: new Set(), answers: new Set() };
          this.routes.set(key, route);
        }
        route.rows = owners;
        if (prune) for (const map of [route.own, route.echoes])
          for (const [token, expiry] of map) if (expiry <= now) map.delete(token);
        if (!route.attempting && route.askAt <= now) this.track(this.ask(route, now));
        if (route.askAt > now) wake = Math.min(wake, route.askAt);
        this.listen(route, now, budget);
        if (route.exact) {
          for (const set of [route.heard, route.answers])
            for (const id of set) if (!owners.some(row => row.id === id)) set.delete(id);
          continue;
        }
        const ids = new Set(owners.map(row => row.topic.key));
        for (const id of route.due.keys()) if (!ids.has(id)) route.due.delete(id);
        const first = Math.min(...route.due.values(), now + Math.max(80, this.random() * 3000));
        for (const id of ids) if (!route.due.has(id)) route.due.set(id, first);
        const oldest = Math.min(...route.due.values());
        if (oldest > now) wake = Math.min(wake, oldest);
        else if (!route.sending && this.sending < 8) this.track(this.batches(route, now));
      }
    }
    for (const [key, route] of this.routes) if (!active.has(key)) {
      this.release(route);
      this.routes.delete(key);
    }
    if (prune) this.lastPrune = now;
    clearTimeout(this.timer);
    if (Number.isFinite(wake)) {
      this.timer = setTimeout(this.d.onStatus, Math.max(1, wake - now));
      this.timer.unref?.();
    }
  }
}

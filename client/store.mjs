import { mkdir, open, readFile, rename, unlink, chmod, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { hostname } from 'node:os';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { AgentError } from './errors.mjs';

export async function atomicWrite(path, bytes, mode = 0o600) {
  const temporary = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const file = await open(temporary, 'wx', mode);
  try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
  try { await rename(temporary, path); await chmod(path, mode); }
  catch (error) { await unlink(temporary).catch(() => {}); throw error; }
}

export class StateStore {
  constructor(directory) { this.directory = resolve(directory); this.queue = Promise.resolve(); this.closed = false; }
  async open() {
    await mkdir(this.directory, {recursive: true, mode: 0o700});
    await chmod(this.directory, 0o700);
    this.lockPath = join(this.directory, 'service.lock');
    await this.acquireLock();
    try {
      const keyPath = join(this.directory, 'storage.key');
      const statePath = join(this.directory, 'state.enc');
      let exists = false;
      try { await stat(statePath); exists = true; } catch (e) { if (e.code !== 'ENOENT') throw e; }
      try { this.key = await readFile(keyPath); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        if (exists) throw new AgentError('MISSING_STORAGE_KEY', 'The original storage.key is required to restore this client.', 500);
        this.key = randomBytes(32);
        const handle = await open(keyPath, 'wx', 0o600);
        try { await handle.writeFile(this.key); await handle.sync(); } finally { await handle.close(); }
      }
      if (this.key.length !== 32) throw new Error('Invalid storage key.');
      this.data = exists ? this.decrypt(await readFile(statePath)) : {
        schema: 1, createdAt: Date.now(), personas: {}, beacons: {}, peers: {}, private: {}, events: [], eventSequence: 0, requests: {}
      };
      if (this.data.schema !== 1 || !this.data.personas || !this.data.beacons || !this.data.private) throw new Error('Unsupported or corrupt client state.');
      await this.save();
      return this;
    } catch (error) { await this.releaseLock(); throw error; }
  }
  async acquireLock() {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        this.lock = await open(this.lockPath, 'wx', 0o600);
        this.lockId = randomBytes(16).toString('hex');
        await this.lock.writeFile(JSON.stringify({pid: process.pid, host: hostname(), id: this.lockId, startedAt: Date.now()}));
        await this.lock.sync(); return;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        let previous;
        try { previous = JSON.parse(await readFile(this.lockPath, 'utf8')); } catch {}
        let live = true;
        if (previous?.host === hostname() && Number.isSafeInteger(previous.pid) && previous.pid > 0) {
          try { process.kill(previous.pid, 0); } catch (e) { if (e.code === 'ESRCH') live = false; }
        }
        if (live || attempt) throw new AgentError('STATE_LOCKED', 'This data directory is already in use, or its service.lock needs manual inspection.', 409);
        // Remove only the unchanged stale lock we inspected.
        const current = JSON.parse(await readFile(this.lockPath, 'utf8'));
        if (current.id !== previous.id) throw new AgentError('STATE_LOCKED', 'Another service acquired this data directory.', 409);
        await unlink(this.lockPath);
      }
    }
  }
  decrypt(bytes) {
    if (bytes.length < 34 || bytes.subarray(0, 6).toString() !== 'OZAG1\n') throw new Error('Invalid encrypted state envelope.');
    const decipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(6, 18));
    decipher.setAAD(Buffer.from('oz-agent-state-v1')); decipher.setAuthTag(bytes.subarray(18, 34));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(34)), decipher.final()]).toString('utf8'));
  }
  save() {
    if (this.closed) return Promise.reject(new Error('State store is closed.'));
    const snapshot = Buffer.from(JSON.stringify(this.data));
    const work = this.queue.then(async () => {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.key, iv);
      cipher.setAAD(Buffer.from('oz-agent-state-v1'));
      const body = Buffer.concat([cipher.update(snapshot), cipher.final()]);
      await atomicWrite(join(this.directory, 'state.enc'), Buffer.concat([Buffer.from('OZAG1\n'), iv, cipher.getAuthTag(), body]));
    });
    this.queue = work.catch(() => {}); return work;
  }
  async releaseLock() {
    await this.lock?.close().catch(() => {}); this.lock = null;
    if (this.lockId) {
      try { const current = JSON.parse(await readFile(this.lockPath, 'utf8')); if (current.id === this.lockId) await unlink(this.lockPath); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
  }
  async close() { if (this.closed) return; await this.queue; this.closed = true; await this.releaseLock(); this.key?.fill(0); }
}

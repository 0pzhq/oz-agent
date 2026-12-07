#!/usr/bin/env node
import {createHash, randomUUID} from 'node:crypto';
import {chmod, cp, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const directories = ['client', 'catalog', 'api', 'docs', 'skills'];
const required = ['README.md', 'SKILL.md', 'AGENTS.md', 'NOTICE.md', 'config.example.json', 'package.json', 'llms.txt'];
const optional = ['package-lock.json', 'SECURITY.md', 'CHANGELOG.md', 'LICENSE', 'LICENSE.md'];
const stateNames = ['storage.key', 'state.enc', 'service.lock', 'runtime.json', 'api-token'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
async function exists(path) {
  try { await lstat(path); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function inside(parent, child) {
  const path = relative(parent, child);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep));
}
async function canonical(path) {
  const missing = [];
  while (!await exists(path)) { missing.unshift(basename(path)); path = dirname(path); }
  return resolve(await realpath(path), ...missing);
}
async function walk(path, output) {
  const stat = await lstat(join(root, path));
  if (stat.isSymbolicLink()) throw Error('Package contains a symbolic link: ' + path);
  if (stat.isDirectory()) {
    for (const name of (await readdir(join(root, path))).sort()) await walk(path + '/' + name, output);
  } else if (stat.isFile()) {
    output.push(path);
  } else throw Error('Unsupported package entry: ' + path);
}

async function install() {
  if (Number(process.versions.node.split('.')[0]) < 22) throw Error('Node.js 22 or later is required.');
  const args = process.argv.slice(2);
  if (args.length > 1 || (args[0]?.startsWith('-') && args[0] !== '--help')) throw Error('Usage: node scripts/install.mjs [INSTALL_DIRECTORY]');
  if (args[0] === '--help') {
    console.log('Usage: node scripts/install.mjs [INSTALL_DIRECTORY]\nCopies application files and creates a launcher. The service starts separately.');
    return;
  }
  const selected = resolve(args[0] || (process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || homedir(), 'OZ-Agent')
    : join(homedir(), '.local/share/oz-agent')));
  if (await exists(selected) && (await lstat(selected)).isSymbolicLink()) throw Error('The installation directory must be a regular directory.');
  const destination = await canonical(selected), source = await realpath(root);
  if (inside(source, destination) || inside(destination, source)) throw Error('Choose an installation directory separate from the source package.');
  if (await exists(destination)) {
    const stat = await lstat(destination);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error('The installation directory must be a regular directory.');
    for (const name of stateNames) if (await exists(join(destination, name))) throw Error('Choose an application directory separate from participant data: ' + name);
  }

  const entries = [...directories, ...required];
  for (const name of optional) if (await exists(join(root, name))) entries.push(name);
  const files = [];
  for (const entry of entries) await walk(entry, files);
  const manifest = new Map();
  for (const line of (await readFile(join(root, 'SHA256SUMS'), 'utf8')).trimEnd().split('\n')) {
    const match = /^([a-f0-9]{64})  ([^\\\r\n]+)$/.exec(line);
    if (!match || match[2].startsWith('/') || match[2].split('/').some(part => !part || part === '.' || part === '..') || manifest.has(match[2])) throw Error('Invalid package checksum manifest.');
    manifest.set(match[2], match[1]);
  }
  for (const path of files) {
    if (!manifest.has(path) || hash(await readFile(join(root, path))) !== manifest.get(path)) throw Error('Package checksum mismatch: ' + path);
  }
  const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;

  await mkdir(destination, {recursive: true});
  const lockPath = join(destination, '.oz-install.lock');
  const lock = await open(lockPath, 'wx', 0o600).catch(error => {
    if (error.code === 'EEXIST') throw Error('Another installation is using this directory.');
    throw error;
  });
  let stage, recoveryNeeded = false;
  const changed = [];
  try {
    stage = await mkdtemp(join(dirname(destination), '.oz-agent-install-'));
    const incoming = join(stage, 'incoming'), backup = join(stage, 'backup');
    await mkdir(incoming); await mkdir(backup);
    for (const entry of entries) await cp(join(root, entry), join(incoming, entry), {recursive: true});
    for (const path of files) {
      if (hash(await readFile(join(incoming, path))) !== manifest.get(path)) throw Error('Package changed during installation: ' + path);
    }
    await writeFile(join(incoming, 'SHA256SUMS'), files.sort().map(path => `${manifest.get(path)}  ${path}\n`).join(''));
    entries.push('SHA256SUMS');
    // Replace whole owned directories so obsolete application modules disappear.
    // Unrelated files in the installation directory remain in place.
    for (const entry of [...entries, 'qualification']) {
      const target = join(destination, entry), saved = join(backup, entry);
      const record = {target, saved, backedUp: false, installed: false};
      changed.push(record);
      if (await exists(target)) { await rename(target, saved); record.backedUp = true; }
      if (entry !== 'qualification') { await rename(join(incoming, entry), target); record.installed = true; }
    }

    const bin = process.platform === 'win32' ? destination : resolve(process.env.OZ_AGENT_BIN_DIR || join(homedir(), '.local/bin'));
    await mkdir(bin, {recursive: true});
    const launcher = join(bin, process.platform === 'win32' ? 'oz-agent.cmd' : 'oz-agent');
    const temporaryLauncher = launcher + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temporaryLauncher, process.platform === 'win32'
        ? '@echo off\r\nnode "%~dp0client\\oz.mjs" %*\r\n'
        : '#!/bin/sh\nexec node ' + quote(join(destination, 'client/oz.mjs')) + ' "$@"\n', {mode: 0o755});
      if (process.platform !== 'win32') await chmod(temporaryLauncher, 0o755);
      await rename(temporaryLauncher, launcher);
    } finally { await rm(temporaryLauncher, {force: true}); }
    console.log(`Installed OZ Agent v${version} in ${destination}\nLauncher: ${launcher}\nStart: ${launcher} up\nStatus: ${launcher} status`);
  } catch (error) {
    const failures = [];
    for (const entry of changed.reverse()) {
      try {
        if (entry.installed) await rm(entry.target, {recursive: true, force: true});
        if (entry.backedUp) await rename(entry.saved, entry.target);
      } catch (failure) { failures.push(failure); }
    }
    if (failures.length) {
      recoveryNeeded = true;
      throw new AggregateError([error, ...failures], 'Installation could not be rolled back completely. Recovery files are preserved at ' + stage);
    }
    throw error;
  } finally {
    if (stage && !recoveryNeeded) await rm(stage, {recursive: true, force: true});
    await lock.close(); await rm(lockPath, {force: true});
  }
}

install().catch(error => { console.error(error.message); process.exitCode = 1; });

import test from 'node:test';
import assert from 'node:assert/strict';
import {cp, mkdtemp, mkdir, readFile, rm, writeFile, access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec = promisify(execFile);

test('installer replaces owned modules, preserves unrelated files, and rejects damaged input before changing the installation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oz-installer-'));
  const source = join(dir, 'source'), destination = join(dir, "installed agent's files"), bin = join(dir, 'bin');
  try {
    const entries = ['client', 'catalog', 'api', 'docs', 'skills', 'scripts', 'README.md', 'SKILL.md', 'AGENTS.md', 'NOTICE.md', 'config.example.json', 'package.json', 'llms.txt', 'SHA256SUMS'];
    for (const entry of entries) await cp(resolve(entry), join(source, entry), {recursive: true});
    const install = () => exec(process.execPath, [join(source, 'scripts/install.mjs'), destination], {env: {...process.env, OZ_AGENT_BIN_DIR: bin}, timeout: 20000});
    await install();
    assert.equal(await readFile(join(destination, 'llms.txt'),'utf8'),await readFile(join(source, 'llms.txt'),'utf8'));
    await writeFile(join(destination, 'client', 'obsolete.mjs'), 'obsolete');
    await writeFile(join(destination, 'keep.txt'), 'user-owned');
    await install();
    await assert.rejects(access(join(destination, 'client', 'obsolete.mjs')));
    assert.equal(await readFile(join(destination, 'keep.txt'), 'utf8'), 'user-owned');
    const version = JSON.parse(await readFile(join(source, 'package.json'), 'utf8')).version;
    const result = process.platform === 'win32'
      ? await exec(process.execPath, [join(destination, 'client/oz.mjs'), 'version'])
      : await exec(join(bin, 'oz-agent'), ['version']);
    assert.equal(JSON.parse(result.stdout).version, version);
    const before = await readFile(join(destination, 'client/oz.mjs'));
    await writeFile(join(source, 'client/oz.mjs'), 'damaged');
    await assert.rejects(install(), /Package checksum mismatch/);
    assert.deepEqual(await readFile(join(destination, 'client/oz.mjs')), before);
    if (process.platform !== 'win32') {
      await writeFile(join(source, 'client/oz.mjs'), before);
      await writeFile(join(destination, 'client/rollback-marker.txt'), 'previous-installation');
      const blockedBin = join(dir, 'not-a-directory');
      await writeFile(blockedBin, 'unrelated-file');
      await assert.rejects(exec(process.execPath, [join(source, 'scripts/install.mjs'), destination], {env: {...process.env, OZ_AGENT_BIN_DIR: blockedBin}}));
      assert.equal(await readFile(join(destination, 'client/rollback-marker.txt'), 'utf8'), 'previous-installation');
      assert.equal(await readFile(blockedBin, 'utf8'), 'unrelated-file');
    }
  } finally { await rm(dir, {recursive: true, force: true}); }
});

test('installer refuses an application destination containing participant state', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oz-installer-state-'));
  try {
    await mkdir(join(dir, 'data'));
    await writeFile(join(dir, 'data', 'storage.key'), 'existing-key');
    await assert.rejects(exec(process.execPath, [resolve('scripts/install.mjs'), join(dir, 'data')]), /separate from participant data/);
    assert.equal(await readFile(join(dir, 'data', 'storage.key'), 'utf8'), 'existing-key');
  } finally { await rm(dir, {recursive: true, force: true}); }
});

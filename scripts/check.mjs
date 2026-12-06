import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
process.chdir(root);
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const pkg = await json('package.json');
const lock = await json('package-lock.json');
const build = await json('docs/BUILD.json');
const api = await json('api/openapi.json');
assert.match(pkg.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, 'Use a semantic release version.');
for (const [label, version] of [['package lock', lock.version], ['package lock root', lock.packages[''].version], ['API', api.info.version], ['build', build.version]]) {
  assert.equal(version, pkg.version, `${label} version must match package.json.`);
}
assert.equal(build.entry, 'client/oz.mjs');
const sourceService = await readFile('src/service.mjs', 'utf8');
const release = sourceService.match(/export const RELEASE\s*=\s*'([^']+)'/)?.[1];
assert.equal(build.release, release, 'Compatibility release must match the runtime.');
for (const path of ['src/cli.mjs', 'src/service.mjs']) {
  const source = await readFile(path, 'utf8');
  assert.equal(source.match(/\bversion:\s*'([^']+)'/)?.[1], pkg.version, `${path} version must match package.json.`);
}
for (const [name, version] of Object.entries(pkg.dependencies)) {
  assert.equal(build.dependencies.find(row => row.name === name)?.version, version, `Bundled ${name} version must match package.json.`);
  assert.equal(lock.packages[`node_modules/${name}`]?.version, version, `Locked ${name} version must match package.json.`);
}

async function inventory(directory) {
  const paths = [];
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const path = join(directory, entry.name).replaceAll('\\', '/');
    if (entry.isDirectory()) paths.push(...await inventory(path));
    else {
      assert(entry.isFile() && entry.name.endsWith('.mjs'), `Unexpected runtime entry: ${path}`);
      paths.push(path);
    }
  }
  return paths.sort();
}
const sources = await inventory('src');
const expected = sources.map(path => path === 'src/cli.mjs' ? 'client/oz.mjs' : path.replace(/^src\//, 'client/')).sort();
assert.deepEqual(await inventory('client'), expected, 'The runtime must contain exactly the source modules. Run npm run build.');
assert.deepEqual(Object.keys(build.files).sort(), expected, 'The build manifest must list every runtime module.');
for (const path of sources) {
  const target = path === 'src/cli.mjs' ? 'client/oz.mjs' : path.replace(/^src\//, 'client/');
  const bytes = await readFile(target);
  assert.deepEqual(bytes, await readFile(path), `${target} is stale. Run npm run build.`);
  assert.equal(bytes.length, build.files[target].bytes, `${target} size differs from the build manifest.`);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), build.files[target].sha256, `${target} hash differs from the build manifest.`);
}
console.log(`Release ${pkg.version}: versions, source modules, and build manifest agree.`);

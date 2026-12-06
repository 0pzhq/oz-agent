import {readFile, writeFile, mkdir, chmod, copyFile, readdir, rm} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
process.chdir(root);
const previous = JSON.parse(await readFile('docs/BUILD.json', 'utf8'));
const {version} = JSON.parse(await readFile('package.json', 'utf8'));
const files = {};

async function copy(source, destination) {
  await mkdir(destination, {recursive: true});
  const entries = (await readdir(source, {withFileTypes: true})).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (const entry of entries) {
    const from = join(source, entry.name);
    const to = join(destination, entry.name === 'cli.mjs' && source === 'src' ? 'oz.mjs' : entry.name);
    if (entry.isDirectory()) await copy(from, to);
    else if (entry.isFile() && entry.name.endsWith('.mjs')) {
      await copyFile(from, to);
      const bytes = await readFile(to);
      files[to.replaceAll('\\', '/')] = {sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length};
    } else throw new Error(`Unexpected source entry: ${from}`);
  }
}

// Remove obsolete modules so a build cannot silently ship an earlier file.
await rm('client', {recursive: true, force: true});
await copy('src', 'client');
await chmod('client/oz.mjs', 0o755);
const unchanged = previous.version === version && JSON.stringify(previous.files) === JSON.stringify(files);
const epoch = process.env.SOURCE_DATE_EPOCH;
if (epoch !== undefined && !/^\d+$/.test(epoch)) throw new Error('SOURCE_DATE_EPOCH must be an integer Unix timestamp.');
const builtAt = unchanged ? previous.builtAt : new Date(epoch === undefined ? Date.now() : Number(epoch) * 1000).toISOString();
const manifest = {
  release: 'OZ-AGENT-003',
  version,
  builtAt,
  node: unchanged ? previous.node : process.version,
  entry: 'client/oz.mjs',
  format: 'self-contained ESM module graph; no node_modules required',
  parent: 'OZ-AGENT-002',
  dependencyBundle: 'src/vendor/runtime-deps.mjs extracted from parent runtime',
  dependencyProvenance: previous.dependencyProvenance ?? {parentBundleSha256: previous.sha256, originalEsbuild: previous.esbuild},
  dependencies: previous.dependencies,
  files,
};
await writeFile('docs/BUILD.json', JSON.stringify(manifest, null, 2) + '\n');
console.log(`Built OZ Agent ${version}: ${Object.keys(files).length} runtime modules.`);

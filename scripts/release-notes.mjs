import {readFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const {version} = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const sections = (await readFile(join(root, 'CHANGELOG.md'), 'utf8')).split(/^## /m).slice(1);
const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const section = sections.find(value => new RegExp(`^\\[?${escaped}\\]?(?:\\s|$)`).test(value));
const release = `https://github.com/0pzhq/oz-agent/blob/v${version}`;
const body = section ? section.split('\n').slice(1).join('\n').trim() :
  `OZ Agent v${version} runs on Node.js 22 or newer. Verify the archive with SHA256SUMS.txt before extracting it.\n\n[Quickstart](${release}/docs/QUICKSTART.md) · [API](${release}/docs/API.md) · [Discovery coordinates](${release}/docs/DISCOVERY-COORDINATES.md)`;
if (!body) throw new Error(`CHANGELOG.md has no release notes for ${version}.`);
process.stdout.write(body + '\n');

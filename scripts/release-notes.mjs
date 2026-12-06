import {readFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const {version} = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const sections = (await readFile(join(root, 'CHANGELOG.md'), 'utf8')).split(/^## /m).slice(1);
const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const section = sections.find(value => new RegExp(`^\\[?${escaped}\\]?(?:\\s|$)`).test(value));
if (!section) throw new Error(`CHANGELOG.md must contain a "## ${version}" section.`);
const body = section.slice(section.indexOf('\n') + 1).trim();
if (!body) throw new Error(`CHANGELOG.md has no release notes for ${version}.`);
process.stdout.write(body + '\n');

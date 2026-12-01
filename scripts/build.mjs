import {readFile,writeFile,mkdir,chmod,copyFile,readdir} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const root=dirname(dirname(fileURLToPath(import.meta.url)));process.chdir(root);
const previous=JSON.parse(await readFile('docs/BUILD.json','utf8'));
const files={};
async function copy(source,destination){
 await mkdir(destination,{recursive:true});
 for(const entry of (await readdir(source,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
  const from=join(source,entry.name),to=join(destination,entry.name==='cli.mjs'&&source==='src'?'oz.mjs':entry.name);
  if(entry.isDirectory())await copy(from,to);else if(entry.isFile()){
   await copyFile(from,to);const bytes=await readFile(to);files[to]={sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length};
  }
 }
}
await copy('src','client');await chmod('client/oz.mjs',0o755);
await writeFile('docs/BUILD.json',JSON.stringify({release:'OZ-AGENT-003',builtAt:new Date().toISOString(),node:process.version,entry:'client/oz.mjs',format:'self-contained ESM module graph; no node_modules required',parent:'OZ-AGENT-002',dependencyBundle:'src/vendor/runtime-deps.mjs extracted from parent runtime',dependencyProvenance:previous.dependencyProvenance??{parentBundleSha256:previous.sha256,originalEsbuild:previous.esbuild},dependencies:previous.dependencies,files},null,2)+'\n');
console.log(`Built ${Object.keys(files).length} runtime modules; no network or npm install required.`);

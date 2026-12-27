import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,cp,readFile,rm,access,writeFile,appendFile,utimes,symlink,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function releaseFixture(t) {
 const directory=await mkdtemp(join(tmpdir(),'oz-release-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const root=join(directory,'application');
 await cp(resolve('.'),root,{recursive:true,filter:path=>!path.slice(resolve('.').length).split(/[\\/]/).some(part=>['.git','node_modules','dist','test-results','qualification','__pycache__'].includes(part))});
 const run=(...args)=>exec('python3',[join(root,'scripts/package.py'),...args],{cwd:root,timeout:20000});
 await exec(process.execPath,[join(root,'scripts/build.mjs')],{cwd:root,timeout:20000});
 return {directory,root,run};
}

test('release archives are versioned, reproducible, and covered by the package manifest',async t=>{
 const {directory,root,run}=await releaseFixture(t);
 const {version}=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
 const first=join(directory,'first'),second=join(directory,'second');
 await run('--output-dir',first);
 await utimes(join(root,'README.md'),new Date(),new Date());
 await run('--output-dir',second);
 const filename=`oz-agent-v${version}.zip`;
 assert.deepEqual(await readFile(join(first,filename)),await readFile(join(second,filename)));
 const checked=await exec('python3',['-c',[
  'import hashlib,sys,zipfile',
  'with zipfile.ZipFile(sys.argv[1]) as z:',
  ' names=z.namelist(); prefix=sys.argv[2]+"/"',
  ' assert all(n.startswith(prefix) for n in names)',
  ' assert all(part not in {".git","node_modules","qualification","test-results","dist"} for n in names for part in n.split("/"))',
  ' manifest=z.read(prefix+"SHA256SUMS").decode().splitlines()',
  ' assert len(manifest)+1==len(names)',
  ' for line in manifest:',
  '  digest,path=line.split("  ",1)',
  '  assert hashlib.sha256(z.read(prefix+path)).hexdigest()==digest',
  ' assert (z.getinfo(prefix+"client/oz.mjs").external_attr>>16)&0o777==0o755',
 ].join('\n'),join(first,filename),`oz-agent-v${version}`],{timeout:20000});
 assert.equal(checked.stderr,'');
 await run('--check');
 await appendFile(join(root,'README.md'),'\nChanged documentation.\n');
 await assert.rejects(run('--check'),/SHA256SUMS is stale/);
});

test('release packaging rejects private artifacts and symlinks in distributable directories',async t=>{
 const {directory,root,run}=await releaseFixture(t);
 const privateFile=join(root,'docs/api-token');
 await writeFile(privateFile,'not-a-real-token');
 await assert.rejects(run('--manifest-only'),/Unexpected private or temporary artifact/);
 await rm(privateFile);
 if(process.platform!=='win32'){
  await writeFile(join(directory,'outside.txt'),'outside package');
  await symlink(join(directory,'outside.txt'),join(root,'docs/linked.txt'));
  await assert.rejects(run('--manifest-only'),/Unexpected private or temporary artifact/);
 }
});

test('rebuild preserves stable metadata and removes obsolete runtime files',async t=>{
 const {root}=await releaseFixture(t);
 const before=await readFile(join(root,'docs/BUILD.json'));
 await writeFile(join(root,'client/obsolete.mjs'),'export const obsolete=true;\n');
 await assert.rejects(exec(process.execPath,[join(root,'scripts/check.mjs')],{cwd:root}),/exactly the source modules/);
 await exec(process.execPath,[join(root,'scripts/build.mjs')],{cwd:root});
 assert.deepEqual(await readFile(join(root,'docs/BUILD.json')),before);
 assert(!(await readdir(join(root,'client'))).includes('obsolete.mjs'));
 await exec(process.execPath,[join(root,'scripts/check.mjs')],{cwd:root});
});

test('bundled CLI launches alone without node_modules, persists state, and shuts down its detached service',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'oz-bundle-')),data=join(directory,'state'),root=join(directory,'application');let pid;
 const run=async(...args)=>{const result=await exec(process.execPath,[join(root,'client/oz.mjs'),...args,'--data-dir',data],{cwd:directory,timeout:20000});return JSON.parse(result.stdout);};
 try{
  for(const item of ['client','catalog','api'])await cp(resolve(item),join(root,item),{recursive:true});
  await assert.rejects(access(join(root,'node_modules')));
  const started=await run('up','--offline','--port','0');assert.equal(started.status,'started');pid=started.pid;
  const status=(await run('status')).result;assert.equal(status.catalog.topicCount,7625);assert.equal(status.connected,false);
  const token=(await readFile(join(data,'api-token'),'utf8')).trim();
  const response=await fetch(started.url+'/v1/personas',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({name:'Standalone bundle'})});assert.equal(response.status,201);const persona=(await response.json()).result;
  assert((await run('stop')).result.stopping);
  for(let i=0;i<100;i++){try{await access(join(data,'service.lock'));}catch{break;}await sleep(50);}
  await assert.rejects(access(join(data,'service.lock')));
  const restarted=await run('up','--offline','--port','0');pid=restarted.pid;assert((await run('call','GET','/v1/personas')).result.items.some(row=>row.id===persona.id));
  await run('stop');for(let i=0;i<100;i++){try{await access(join(data,'service.lock'));}catch{break;}await sleep(50);}
  await assert.rejects(access(join(data,'service.lock')));pid=null;
 }finally{if(pid)try{process.kill(pid,'SIGTERM');}catch{}await rm(directory,{recursive:true,force:true});}
});

test('release guides, schema and packaged private expression rules agree', async () => {
  const {version}=JSON.parse(await readFile('package.json','utf8'));
  const {components:{schemas}}=JSON.parse(await readFile('api/openapi.json','utf8'));
  assert.equal(schemas.SystemStatus.properties.version.const,version);
  for (const file of ['README.md','AGENTS.md','SKILL.md','skills/opportunity-zone/SKILL.md',
    'skills/opportunity-zone/references/knowledge.md','llms.txt','docs/API.md','docs/QUICKSTART.md','docs/HOSTING.md']) {
    const text=await readFile(file,'utf8');
    assert.ok(text.includes('v'+version),file);
    for (const [,pin] of text.matchAll(/oz-agent\/(?:blob\/|releases\/(?:tag|download)\/)?v(\d+\.\d+\.\d+)\b/g))
      assert.equal(pin,version,file);
  }
  const {normalizeCard}=await import('../client/private.mjs');
  for (const key of ['moods','intentions','emojis']) {
    const spec=schemas.IntroductionCard.properties[key];
    const values=Array.from({length:8},(_,i)=>String(i));
    const input={presentation:'anonymous',[key]:[...values,values[0]]};
    assert.deepEqual(normalizeCard(input)[key],values);
    assert.equal(spec.maxItems,undefined);
    assert.notEqual(spec.uniqueItems,true);
    assert.equal(spec.items.maxLength,256);
    assert.throws(()=>normalizeCard({...input,[key]:['x'.repeat(257)]}));
    assert.throws(()=>normalizeCard({...input,[key]:Array.from({length:500},(_,i)=>i+'x'.repeat(200))}));
  }
});

test('an unpublished version can link to its usage guides without a history entry',async t=>{
  const {root}=await releaseFixture(t);
  const pkg=join(root,'package.json'),version='999.0.0';
  await writeFile(pkg,JSON.stringify({version}));
  const {stdout}=await exec(process.execPath,[join(root,'scripts/release-notes.mjs')],{cwd:root});
  for(const guide of ['QUICKSTART','API','DISCOVERY-COORDINATES']){
    assert.ok(stdout.includes('/blob/v'+version+'/docs/'+guide+'.md'));
  }
});

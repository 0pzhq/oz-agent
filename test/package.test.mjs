import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,cp,readFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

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

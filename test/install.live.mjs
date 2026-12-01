/** Local POSIX install/replacement/rollback continuity, using the same first candidate bytes. No live network. */
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,cp,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {AgentService} from '../src/service.mjs';
import {StateStore} from '../src/store.mjs';
const exec=promisify(execFile),root=dirname(dirname(fileURLToPath(import.meta.url)));
const dir=await mkdtemp(join(tmpdir(),'oz-install-')),target=join(dir,'installed'),bin=join(dir,'bin'),data=join(dir,'participant-state'),rollback=join(dir,'rollback-copy');
const evidence={suite:'POSIX installation, same-candidate replacement and rollback continuity',at:new Date().toISOString(),scope:'Local POSIX / '+process.version+'; same-candidate application-file replacement and rollback, not a cross-version migration test.',checks:[]};
let pid;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function install(){await exec('sh',[join(root,'install.sh'),target],{env:{...process.env,OZ_AGENT_BIN_DIR:bin},timeout:20000});}
async function run(...args){const out=await exec(join(bin,'oz-agent'),[...args,'--data-dir',data],{timeout:20000});return JSON.parse(out.stdout);}
async function stop(){await run('stop');for(let n=0;n<100;n++){try{await access(join(data,'service.lock'));}catch{pid=null;return;}await pause(50);}throw Error('Service did not release its state lock');}
async function snapshot(){const store=await new StateStore(data).open();try{return {installation:store.data.installation,personas:store.data.personas,beacons:store.data.beacons,private:store.data.private,token:await readFile(join(data,'api-token'),'utf8')};}finally{await store.close();}}
try{
 if(process.platform==='win32')throw Error('This qualification script requires POSIX shell; Windows installer has a separate unexecuted platform boundary.');
 const seed=await new AgentService({dataDir:data,bundleRoot:root,connect:false}).open();
 const persona=await seed.createPersona({name:'Install continuity qualification'});
 await seed.discovery.create({personaId:persona.id,topicId:'oz:od:40040103000000000',latitude:0,longitude:0,precision:6,participation:{mode:'VIRTUAL',roles:['connecting'],relevants:[]}});
 await seed.private.endpoint(persona.id,'pair','installation-continuity');await seed.close();const original=await snapshot();
 await install();await cp(target,rollback,{recursive:true});
 const first=await run('up','--offline','--port','0');pid=first.pid;assert.equal((await run('status')).result.personas,1);await stop();assert.deepEqual(await snapshot(),original);evidence.checks.push('POSIX installer and wrapper launch the bundled runtime with existing participant state');
 await install();pid=(await run('up','--offline','--port','0')).pid;assert.equal((await run('call','GET','/v1/beacons')).result.items.length,1);await stop();assert.deepEqual(await snapshot(),original);evidence.checks.push('Reinstall/application replacement preserves installation key, Persona, Beacon identity, private keys and API credential');
 await rm(target,{recursive:true,force:true});await cp(rollback,target,{recursive:true});pid=(await run('up','--offline','--port','0')).pid;assert.equal((await run('status')).result.catalog.topicCount,7625);await stop();assert.deepEqual(await snapshot(),original);evidence.checks.push('Restoring saved application bytes preserves the same independent state directory and identities');
 evidence.result='PASS';console.log(JSON.stringify({result:evidence.result,checks:evidence.checks},null,2));
}catch(error){evidence.result='FAIL';evidence.error=error.message;console.error(error.stack);process.exitCode=1;}
finally{if(pid)try{process.kill(pid,'SIGTERM');}catch{}await mkdir(join(root,'qualification'),{recursive:true});await writeFile(join(root,'qualification/install-rollback.json'),JSON.stringify(evidence,null,2)+'\n');await rm(dir,{recursive:true,force:true});}

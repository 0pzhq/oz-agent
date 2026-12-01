import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,unlink,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {StateStore} from '../src/store.mjs';
import {createIdentity,validateIdentity,sealBackup,openBackup} from '../src/identity.mjs';

test('encrypted state survives ordered saves and rejects a second process owner',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'oz-state-'));let store;
 try{store=await new StateStore(dir).open();store.data.personas.a={name:'secret-persona-marker'};
 const first=store.save();store.data.eventSequence=7;const second=store.save();await Promise.all([first,second]);
 const bytes=await readFile(join(dir,'state.enc'));assert(!bytes.includes(Buffer.from('secret-persona-marker')));
 assert.equal((await stat(join(dir,'state.enc'))).mode&0o777,0o600);
 await assert.rejects(new StateStore(dir).open(),e=>e.code==='STATE_LOCKED');await store.close();
 store=await new StateStore(dir).open();assert.equal(store.data.personas.a.name,'secret-persona-marker');assert.equal(store.data.eventSequence,7);
 }finally{await store?.close();await rm(dir,{recursive:true,force:true});}
});
test('existing state fails closed when its key is missing or ciphertext is altered',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'oz-state-'));let store;
 try{store=await new StateStore(dir).open();await store.close();const key=await readFile(join(dir,'storage.key'));await unlink(join(dir,'storage.key'));
 await assert.rejects(new StateStore(dir).open(),e=>e.code==='MISSING_STORAGE_KEY');await writeFile(join(dir,'storage.key'),key,{mode:0o600});
 const bytes=await readFile(join(dir,'state.enc'));bytes[bytes.length-1]^=1;await writeFile(join(dir,'state.enc'),bytes);
 await assert.rejects(new StateStore(dir).open());assert.deepEqual(await readFile(join(dir,'state.enc')),bytes);
 }finally{await store?.close();await rm(dir,{recursive:true,force:true});}
});
test('Persona backups require passphrase and integrity; identity private key must match',async()=>{
 const identity=await createIdentity();await validateIdentity(identity);const other=await createIdentity();
 await assert.rejects(validateIdentity({...identity,privateKeyJwk:other.privateKeyJwk}));
 const data={schema:1,secret:'private data',identity};const envelope=await sealBackup(data,'correct backup passphrase');
 assert.deepEqual(await openBackup(envelope,'correct backup passphrase'),data);assert(!JSON.stringify(envelope).includes('private data'));
 await assert.rejects(openBackup(envelope,'wrong passphrase'),e=>e.code==='INVALID_BACKUP');
 const body=Buffer.from(envelope.body,'base64');body[0]^=1;
 await assert.rejects(openBackup({...envelope,body:body.toString('base64')},'correct backup passphrase'));
});

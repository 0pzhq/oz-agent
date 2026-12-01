import { webcrypto, randomUUID, scrypt as scryptCallback, randomBytes, createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { AgentError, requireThat } from './errors.mjs';
const scrypt = promisify(scryptCallback);
export const hex = value => Buffer.from(value).toString('hex');
export const sha256 = value => createHash('sha256').update(value).digest('hex');
export async function createIdentity() {
  const pair = await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  const publicKey = hex(await webcrypto.subtle.exportKey('raw',pair.publicKey));
  return {publicKey,token:sha256(Buffer.from(publicKey,'hex')),privateKeyJwk:await webcrypto.subtle.exportKey('jwk',pair.privateKey)};
}
const keyCache = new WeakMap();
export async function signer(identity) {
  if (identity.privateKey) return identity.privateKey;
  let key = keyCache.get(identity);
  if (!key) { key = await webcrypto.subtle.importKey('jwk',identity.privateKeyJwk,{name:'ECDSA',namedCurve:'P-256'},false,['sign']); keyCache.set(identity,key); }
  return key;
}
export async function validateIdentity(identity) {
  requireThat(identity && /^04[a-f0-9]{128}$/.test(identity.publicKey) && /^[a-f0-9]{64}$/.test(identity.token), 'INVALID_BACKUP', 'Invalid participation identity.');
  const key = await webcrypto.subtle.importKey('jwk',identity.privateKeyJwk,{name:'ECDSA',namedCurve:'P-256'},true,['sign']);
  const jwk = await webcrypto.subtle.exportKey('jwk',key);
  const publicJwk = {kty:jwk.kty,crv:jwk.crv,x:jwk.x,y:jwk.y};
  const pub = await webcrypto.subtle.importKey('jwk',publicJwk,{name:'ECDSA',namedCurve:'P-256'},true,['verify']);
  const raw = hex(await webcrypto.subtle.exportKey('raw',pub));
  requireThat(raw === identity.publicKey && sha256(Buffer.from(raw,'hex')) === identity.token,'INVALID_BACKUP','Identity key binding failed.');
  const probe=randomBytes(32),signature=await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,probe);
  requireThat(await webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},pub,signature,probe),'INVALID_BACKUP','Identity private key binding failed.');
}
export function newId() { return randomUUID(); }
export async function sealBackup(payload, passphrase) {
  requireThat(typeof passphrase === 'string' && passphrase.length >= 12 && passphrase.length <= 1024,'INVALID_PASSPHRASE','Use a backup passphrase of 12–1024 characters.');
  const salt = randomBytes(16), iv = randomBytes(12);
  const key = await scrypt(passphrase,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
  try {
    const cipher = createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from('oz-agent-persona-backup-v1'));
    const body = Buffer.concat([cipher.update(JSON.stringify(payload),'utf8'),cipher.final()]);
    return {format:'oz-agent-persona-backup-v1',kdf:'scrypt-32768-8-1',salt:salt.toString('base64'),iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),body:body.toString('base64')};
  } finally { key.fill(0); }
}
export async function openBackup(envelope,passphrase) {
  requireThat(envelope?.format==='oz-agent-persona-backup-v1' && envelope.kdf==='scrypt-32768-8-1','INVALID_BACKUP','Unsupported Persona backup format.');
  requireThat(typeof passphrase==='string' && passphrase.length<=1024,'INVALID_PASSPHRASE','A backup passphrase is required.');
  try {
    const salt=Buffer.from(envelope.salt,'base64'),iv=Buffer.from(envelope.iv,'base64'),tag=Buffer.from(envelope.tag,'base64'),body=Buffer.from(envelope.body,'base64');
    if(salt.length!==16||iv.length!==12||tag.length!==16||body.length>16*1024*1024)throw Error();
    const key=await scrypt(passphrase,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
    try {const cipher=createDecipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(envelope.format));cipher.setAuthTag(tag);return JSON.parse(Buffer.concat([cipher.update(body),cipher.final()]).toString());}
    finally {key.fill(0);}
  } catch {throw new AgentError('INVALID_BACKUP','The backup or passphrase is invalid.');}
}

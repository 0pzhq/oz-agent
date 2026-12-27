/** OZ-052 directed envelope codec. Ported from CLIENT-082 data.js (vd.seal/open).
 * Wire algorithms and signed field ordering are intentionally unchanged.
 */
import { webcrypto, createHash } from 'node:crypto';
import { CipherSuite, DhkemP256HkdfSha256, HkdfSha256, Aes128Gcm } from './vendor/runtime-deps.mjs';
const subtle = webcrypto.subtle;
export const DIRECTED = 'oz-directed-1';
export const MAX_PACKET = 2 * 1024 * 1024 - 4096;
export const publicKeyPattern = /^04[a-f0-9]{128}$/;
export const signaturePattern = /^[a-f0-9]{128}$/;
export const encode = value => new TextEncoder().encode(JSON.stringify(value));
export const hex = value => Buffer.from(value).toString('hex');
export const unhex = value => new Uint8Array(Buffer.from(value, 'hex'));
export const digest = value => createHash('sha256').update(value).digest('hex');
export const mailbox = publicKey => '/oz/private/v1/mail/' + digest(unhex(publicKey));
export const sameRoute = (a,b) => !!a && !!b && a.sign === b.sign && a.box === b.box && a.server === b.server;
export const validRoute = route => !!route && publicKeyPattern.test(route.sign) && publicKeyPattern.test(route.box) && typeof route.server === 'string' && /^[a-z0-9-]{1,64}$/i.test(route.server);
export function validEvent(e) {
  return !!e && typeof e.id === 'string' && e.id.length > 0 && e.id.length <= 192 && typeof e.requestId === 'string' && e.requestId.length > 0 && e.requestId.length <= 192 && typeof e.kind === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(e.kind) && Number.isSafeInteger(e.at) && e.at > 0 && Number.isSafeInteger(e.seq) && e.seq >= 0 && validRoute(e.from) && validRoute(e.to) && e.from.server === e.to.server;
}
export async function generateKey(algorithm = 'ECDSA') {
  const pair = await subtle.generateKey({name:algorithm,namedCurve:'P-256'},true,algorithm === 'ECDSA' ? ['sign','verify'] : ['deriveBits']);
  return {publicKey:hex(await subtle.exportKey('raw',pair.publicKey)),privateKeyJwk:await subtle.exportKey('jwk',pair.privateKey)};
}
export async function importPrivate(jwk, algorithm='ECDSA') {
  return subtle.importKey('jwk',jwk,{name:algorithm,namedCurve:'P-256'},false,algorithm==='ECDSA'?['sign']:['deriveBits']);
}
export async function sign(privateKey, bytes) {
  const key = privateKey?.type === 'private' ? privateKey : await importPrivate(privateKey);
  return hex(await subtle.sign({name:'ECDSA',hash:'SHA-256'},key,bytes));
}
export async function verify(publicKey, signature, bytes) {
  if(!publicKeyPattern.test(publicKey) || !signaturePattern.test(signature)) return false;
  try {
    const key=await subtle.importKey('raw',unhex(publicKey),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
    return await subtle.verify({name:'ECDSA',hash:'SHA-256'},key,unhex(signature),bytes);
  } catch { return false; }
}
const suite = new CipherSuite({kem:new DhkemP256HkdfSha256(),kdf:new HkdfSha256(),aead:new Aes128Gcm()});
const boxKey = raw => subtle.importKey('raw',unhex(raw),{name:'ECDH',namedCurve:'P-256'},true,[]);
export async function seal(endpoint,event) {
  if(!validEvent(event) || endpoint.sign !== event.from.sign || endpoint.box !== event.from.box) throw Error('Invalid private sender or event binding.');
  const to=mailbox(event.to.sign);
  const bytes=encode([DIRECTED,event.id,event.kind,event.requestId,[event.from.sign,event.from.box],[event.to.sign,event.to.box],event.at,event.seq,event.data]);
  if(bytes.length>1050000) throw Error('Private payload is too large.');
  const signature=await sign(endpoint.signer,bytes);
  const content=encode([Buffer.from(bytes).toString('base64'),signature]);
  const context=await suite.createSenderContext({recipientPublicKey:await boxKey(event.to.box),info:encode([DIRECTED,to])});
  const enc=hex(context.enc);
  const ciphertext=await context.seal(content,encode([DIRECTED,to,enc]));
  const payload=JSON.stringify([DIRECTED,enc,Buffer.from(ciphertext).toString('base64')]);
  if(Buffer.byteLength(payload)>MAX_PACKET) throw Error('Private payload exceeds broker capacity.');
  return {topic:to,payload};
}
const decoder = new TextDecoder('utf-8',{fatal:true});
export async function open(endpoint,{server,topic,payload,retain=false},record) {
  if(retain || Buffer.byteLength(payload)>MAX_PACKET || topic !== mailbox(endpoint.sign)) return;
  try {
    const packet=JSON.parse(decoder.decode(typeof payload==='string'?Buffer.from(payload):payload));
    if(!Array.isArray(packet)||packet.length!==3) return;
    const [version,enc,ciphertext]=packet;
    if(version!==DIRECTED || !publicKeyPattern.test(enc) || typeof ciphertext!=='string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(ciphertext)) return;
    const key=endpoint.decryptor?.type==='private'?endpoint.decryptor:await importPrivate(endpoint.decryptor,'ECDH');
    const context=await suite.createRecipientContext({recipientKey:{privateKey:key,publicKey:await boxKey(endpoint.box)},enc:unhex(enc),info:encode([version,topic])});
    const plaintext=await context.open(new Uint8Array(Buffer.from(ciphertext,'base64')),encode([version,topic,enc]));
    const signed=JSON.parse(decoder.decode(plaintext));
    if(!Array.isArray(signed)||signed.length!==2||typeof signed[0]!=='string') return;
    const bytes=new Uint8Array(Buffer.from(signed[0],'base64'));
    const content=JSON.parse(decoder.decode(bytes));
    if(!Array.isArray(content)||content.length!==9||content[0]!==DIRECTED) return;
    const [,id,kind,requestId,from,to,at,seq,data]=content;
    if(!Array.isArray(from)||from.length!==2||!Array.isArray(to)||to.length!==2) return;
    const event={id,kind,requestId,at,seq,data,from:{sign:from[0],box:from[1],server},to:{sign:to[0],box:to[1],server}};
    if(!validEvent(event)||!sameRoute(event.to,{sign:endpoint.sign,box:endpoint.box,server})||!await verify(event.from.sign,signed[1],bytes)) return;
    if(record&&(record.source!==event.from.sign||record.id!==custodyId(event))) return;
    return event;
  } catch { return; }
}
export function custodyId(event) {
  const id=event.kind==='ack'?'receipt:'+event.data.eventId+':'+event.data.result:event.id;
  return String(event.at).padStart(16,'0')+String(event.seq).padStart(16,'0')+digest(encode([event.from.sign,event.to.sign,event.requestId,id]));
}
export async function addressMaterial(endpoint,presentation,event) {
  const group=presentation?.sign??'';
  return {v:'oz-address-1',box:endpoint.box,group,groupSig:presentation?await sign(presentation.signer,encode(['oz-address-1',event.publicKey,endpoint.box,event.key,event.revision,group])):''};
}
export async function verifyAddress(event,server) {
  const intro=event?.intro;
  if(event?.action!=='upsert'||intro?.v!=='oz-address-1'||Object.keys(intro).length!==4||!publicKeyPattern.test(event.publicKey)||!publicKeyPattern.test(intro.box)||typeof intro.group!=='string'||typeof intro.groupSig!=='string') return;
  if(intro.group) {
    if(!event.expression?.name||!await verify(intro.group,intro.groupSig,encode(['oz-address-1',event.publicKey,intro.box,event.key,event.revision,intro.group]))) return;
  } else if(intro.groupSig!=='') return;
  const route={sign:event.publicKey,box:intro.box,server};
  return validRoute(route)?{route,peerKey:intro.group?'persona:'+digest(unhex(intro.group)):'scope:'+JSON.stringify([event.kind,event.source,event.key,event.token])}:undefined;
}
export async function presentationProof(endpoint,presentation) {
  return {key:presentation.sign,signature:await sign(presentation.signer,encode(['oz-private-persona-1',endpoint.sign,endpoint.box,presentation.sign]))};
}
export async function verifyPresentation(route,proof) {
  if(proof && await verify(proof.key,proof.signature,encode(['oz-private-persona-1',route.sign,route.box,proof.key]))) return 'persona:'+digest(unhex(proof.key));
}

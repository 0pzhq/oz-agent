// Native OZ Client wire contracts: CLIENT-179 (c4be9555),
// src/live/peer-presence.js and src/social/wire.ts. No new wire version.
import { webcrypto } from 'node:crypto';
import { decodeParticipation, verifySignature } from './vendor/live-codec.mjs';
import { sha256 } from './identity.mjs';
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const encode=value=>encoder.encode(JSON.stringify(value));
const hex=bytes=>Buffer.from(bytes).toString('hex');
const publicKey=/^04[a-f0-9]{128}$/,signature=/^[a-f0-9]{128}$/;
export const PRESENCE_VERSION='oz-topic-presence-1';
export const APPROACH_VERSION='oz-approach-1';
export const PRESENCE_TTL_MS=180000;
export const exactPath=peer=>'/oz/geohash/'+peer.prefix+'/'+peer.hash;
export const basePath=path=>path.slice(0,path.lastIndexOf('/'));
export const physicalBase=path=>/^\/oz\/geohash\/[0123456789bcdefghjkmnpqrstuvwxyz]{3,6}$/.test(path)&&path!='/oz/geohash/00000';
const presenceBytes=p=>encode([PRESENCE_VERSION,p.peer.sig,p.at,p.until,p.topics,...(p.proof?[p.proof]:[])]);
const sign=async(key,bytes)=>hex(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,bytes));
function validPresence(p,path,now){
 return !!p&&Object.keys(p).length===(p.proof?7:6)&&p.v===PRESENCE_VERSION&&p.peer?.kind==='participant'&&['upsert','withdraw'].includes(p.peer.action)&&!(p.peer.action==='withdraw'&&(p.proof||p.topics?.length))&&
  p.at===p.peer.at&&Number.isSafeInteger(p.at)&&Number.isSafeInteger(p.until)&&p.at<=now+5000&&p.until>now&&p.until>p.at&&p.until-p.at<=PRESENCE_TTL_MS&&
  physicalBase(path)&&basePath(exactPath(p.peer))===path&&signature.test(p.sig??'')&&publicKey.test(p.peer.publicKey??'')&&signature.test(p.peer.sig??'')&&
  Array.isArray(p.topics)&&p.topics.length<=1&&p.topics.every(id=>p.peer.source==='semantic'&&id===p.peer.key);
}
export async function signTopicPresence(peer,topics,until,key,proof){
 const p={v:PRESENCE_VERSION,peer,at:peer.at,until,topics:[...new Set(topics)],...(proof?{proof}:{})};
 p.sig=await sign(key,presenceBytes(p));
 if(!validPresence(p,basePath(exactPath(peer)),peer.at))throw Error('Invalid scoped presence');
 const payload=JSON.stringify(p);if(Buffer.byteLength(payload)>2*1024*1024-4096)throw Error('Scoped presence exceeds packet limit');return payload;
}
export async function verifyTopicPresenceEnvelope(payload,path,now=Date.now()){
 try{
  if(!payload?.length||payload.length>2*1024*1024-4096)return;
  const p=JSON.parse(decoder.decode(payload));if(!validPresence(p,path,now))return;
  if(!await verifySignature(p.peer.publicKey,p.sig,presenceBytes(p)))return;
  // The envelope has its own signed expiry; the inner native lease is checked
  // at its signed publication time, not extended or rewritten.
  const event=await decodeParticipation(encode(p.peer),exactPath(p.peer),false,p.peer.at);if(!event||event.sig!==p.peer.sig)return;
  if(event.intro?.group&&!await verifySignature(event.intro.group,event.intro.groupSig,encode(['oz-address-1',event.publicKey,event.intro.box,event.key,event.revision,event.intro.group])))return;
  if(p.proof&&(!bindsApproach(p.proof,event,exactPath(event))||!await verifyApproach(p.proof,exactPath(event),event.at)))return;
  return p;
 }catch{return undefined;}
}
export async function verifyTopicPresence(payload,path,now=Date.now()){return (await verifyTopicPresenceEnvelope(payload,path,now))?.peer;}
const companionBytes=c=>encode([c.v,c.token,c.event,c.key,c.revision,c.at,c.until,c.path,c.sign,c.box,c.group]);
export async function signApproach(event,path,box,group,key,groupKey){
 const c={v:APPROACH_VERSION,token:event.token,event:event.sig,key:event.key,revision:event.revision,at:event.at,until:event.until,path,sign:event.publicKey,box,group,sig:'',groupSig:''};
 c.sig=await sign(key,companionBytes(c));if(group)c.groupSig=await sign(groupKey,companionBytes(c));return c;
}
export async function verifyApproach(c,path,now=Date.now()){
 try{
  if(!c||Object.keys(c).length!==13||c.v!==APPROACH_VERSION||c.path!==path||!/^\/oz\/geohash\/[0123456789bcdefghjkmnpqrstuvwxyz]{3,6}\/[a-f0-9]{16}$/.test(path)||
   !signature.test(c.event??'')||!signature.test(c.sig??'')||!publicKey.test(c.sign??'')||!publicKey.test(c.box??'')||c.token!==sha256(Buffer.from(c.sign,'hex'))||
   typeof c.key!=='string'||path.split('/').at(-1)!==sha256(c.key).slice(0,16)||!Number.isSafeInteger(c.revision)||c.revision<1||!Number.isSafeInteger(c.at)||!Number.isSafeInteger(c.until)||c.at<=0||c.at>now+5000||c.until<=now||c.until<=c.at||c.until-c.at>45000||
   typeof c.group!=='string'||(c.group?!publicKey.test(c.group)||!signature.test(c.groupSig??''):c.groupSig!==''))return false;
  const bytes=companionBytes(c);return await verifySignature(c.sign,c.sig,bytes)&&(!c.group||await verifySignature(c.group,c.groupSig,bytes));
 }catch{return false;}
}
export const bindsApproach=(c,event,path)=>!!c&&!!event&&event.kind==='participant'&&event.action==='upsert'&&!Object.hasOwn(event,'intro')&&c.path===path&&c.event===event.sig&&c.token===event.token&&c.key===event.key&&c.revision===event.revision&&c.at===event.at&&c.until===event.until&&c.sign===event.publicKey&&(!c.group||!!event.expression?.name);
export async function approachAddress(c,event,path,server){
 if(!bindsApproach(c,event,path)||!await verifyApproach(c,path,event.at))return;
 return {route:{sign:c.sign,box:c.box,server},peerKey:c.group?'persona:'+sha256(Buffer.from(c.group,'hex')):'scope:'+JSON.stringify([event.kind,event.source,event.key,event.token])};
}

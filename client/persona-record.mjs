// Persona presence has its own signature. A Topic participant decoder must
// never accept an area record as evidence of joining an exact Topic.
import {parseRoute} from './geo.mjs';
import {sha256,signer} from './identity.mjs';
import {encode,sign,verify,verifyAddress} from './private-codec.mjs';
import {validExpression,ROLES} from './vendor/live-codec.mjs';

export const PRESENCE_KEY='oz:persona-presence';
const hash=sha256(PRESENCE_KEY).slice(0,16);
export const PERSONA_VERSION='oz-persona-presence-1', ART_VERSION='oz-persona-art-1';
const decoder=new TextDecoder('utf-8',{fatal:true});
const baseFields=['v','prefix','token','publicKey','sequence','at','until','sig'];
const validKeys=(row,required,optional)=>required.every(k=>Object.hasOwn(row,k))&&
  Object.keys(row).every(k=>required.includes(k)||optional.includes(k));
const material=r=>encode(r.v===ART_VERSION?
  [r.v,r.prefix,r.token,r.publicKey,r.sequence,r.at,r.until,r.avatar??null,r.background??null]:
  [r.v,r.action,r.prefix,r.token,r.publicKey,r.revision,r.sequence,r.at,r.until,r.expression??null,r.topics,r.intro??null,
    ...(r.more===undefined?[]:[r.more])]);

// Catalog slot ranges, inclusive. A reference never fetches an image or a URL.
const ranges={
  avatar:[[0,250],[256,388],[400,547],[560,718],[720,888],[896,1437],[1440,1486],[1488,1684],[1696,1979],
    [1984,3123],[3136,3285],[3296,3466],[3472,5128],[5136,5279]],
  background:[[0,250],[256,403],[416,923],[928,1516],[1520,1568],[1584,1799],[1808,2091],[2096,3235],
    [3248,5341],[5344,7173],[7184,7354],[7360,8867],[8880,9055]],
};
const graphemes=new Intl.Segmenter();
export function validArt(slot,ref){
  if(typeof ref!=='string'||Buffer.byteLength(ref)>96||!Object.hasOwn(ranges,slot))return false;
  const detail=/^detail-v1\/([ab])(0|[1-9]\d{0,3})$/.exec(ref);
  if(detail)return detail[1]===slot[0]&&ranges[slot].some(([start,end])=>Number(detail[2])>=start&&Number(detail[2])<=end);
  if(/^v[12]\/[a-z0-9-]{1,64}$/.test(ref))return slot==='avatar'||!ref.endsWith('-avatar');
  if(slot==='background')return /^(?:neutral-v1\/[a-z0-9-]{1,64}\/[0-5]|(?:roles|intentions|moods)\/[a-z0-9-]{1,64})$/.test(ref);
  if(!ref.startsWith('symbol/'))return /^(?:geo-v1\/g|branches-v1\/x)\d{3}$/.test(ref);
  const symbol=ref.slice(7);
  return !/[\p{Cc}\p{Cs}\p{Z}]/u.test(symbol)&&/[\p{L}\p{N}\p{P}\p{S}]/u.test(symbol)&&[...graphemes.segment(symbol)].length===1;
}
export async function signRecord(identity,fields){
  const record={...fields,token:identity.token,publicKey:identity.publicKey};
  return {...record,sig:await sign(await signer(identity),material(record))};
}
export function presenceEvent(r){
  return {v:'oz-live-1',kind:'participant',source:'semantic',key:PRESENCE_KEY,hash,mode:'BOTH',roles:[],relevants:[],title:'',
    action:r.action,prefix:r.prefix,token:r.token,publicKey:r.publicKey,revision:r.revision,sequence:r.sequence,at:r.at,until:r.until,
    expression:r.expression,intro:r.intro,sig:r.sig};
}
function validLines(lines){
  return Array.isArray(lines)&&lines.length<=1024&&new Set(lines.map(t=>t?.key)).size===lines.length&&
    lines.every(t=>t&&Object.keys(t).length===3&&typeof t.key==='string'&&t.key.length<=192&&
      /^(?:oz|act|l2):[a-z0-9][a-z0-9:._/-]{0,190}$/.test(t.key)&&['BOTH','VIRTUAL','IRL','NONE'].includes(t.mode)&&
      Array.isArray(t.roles)&&t.roles.length<=ROLES.length&&new Set(t.roles).size===t.roles.length&&t.roles.every(k=>ROLES.includes(k)));
}
export async function verifyRecord(bytes,path,server,now){
  try{
    const route=parseRoute(path);
    if(!route||route.topicHash||route.cell==='00000'||!bytes?.length||bytes.length>262144)return;
    const r=JSON.parse(decoder.decode(bytes));
    if(!r||r.prefix!==route.prefix||typeof r.publicKey!=='string'||!/^04[a-f0-9]{128}$/.test(r.publicKey)||
       r.token!==sha256(Buffer.from(r.publicKey,'hex'))||typeof r.sig!=='string'||![r.at,r.until,r.sequence].every(Number.isSafeInteger)||
       r.sequence<1||r.at>now+5000||r.until<=now||r.until<=r.at||r.until-r.at>180000)return;
    if(r.v===ART_VERSION){
      if(bytes.length>2048||!validKeys(r,baseFields,['avatar','background'])||!await verify(r.publicKey,r.sig,material(r)))return;
      const art={};
      for(const slot of ['avatar','background'])if(validArt(slot,r[slot]))art[slot]=r[slot];
      return {record:r,art};
    }
    if(r.v!==PERSONA_VERSION||!validKeys(r,[...baseFields,'revision','action','topics'],['expression','intro','more'])||
       r.revision!==1||!validLines(r.topics)||!['upsert','withdraw'].includes(r.action))return;
    if(r.action==='withdraw'){
      if(r.topics.length||['expression','intro','more'].some(k=>Object.hasOwn(r,k)))return;
    }else if(!r.expression?.name||!validExpression(r.expression)||r.expression.badges||
      (r.more!==undefined&&(!Number.isSafeInteger(r.more)||r.more<1)))return;
    if(!await verify(r.publicKey,r.sig,material(r)))return;
    if(r.action==='withdraw')return {record:r};
    const event=presenceEvent(r);
    if(typeof r.intro?.box!=='string'||typeof r.intro?.group!=='string'||typeof r.intro?.groupSig!=='string')return;
    const address=await verifyAddress(event,server);
    if(address)return {record:r,event,peerKey:address.peerKey};
  }catch{return;}
}

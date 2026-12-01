/**
 * Controlled Node counterpart for real human-client UI interoperability.
 * Uses AgentService without modifying any runtime/protocol implementation.
 * Only the explicitly named synthetic qualification Personas are contacted.
 * Run manually; --reverse-only starts just agent B against synthetic human A.
 * The printed control directory accepts command.json actions:
 *   {"id":"reverse-1","action":"add-reverse","human":"OZ qualification human cloud B"}
 *   {"id":"recover-1","action":"recover"}
 *   {"id":"stop-1","action":"stop"}
 * An external UI operator accepts/sends only on the synthetic human Personas.
 */
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {AgentService} from '../src/service.mjs';

const root=dirname(dirname(fileURLToPath(import.meta.url)));
const reverseOnly=process.argv.includes('--reverse-only');
const controls=await mkdtemp(join(tmpdir(),'oz-cloud-peer-'));
const evidence=join(root,reverseOnly?'qualification/cloud-node-peer-b.json':'qualification/cloud-node-peer.json');
const statusPath=join(controls,'status.json'),commandPath=join(controls,'command.json');
const topicId='oz:od:40040103000000000';
const actors=[];
const report={suite:'Node counterpart for actual human-client cloud browser qualification',
  release:'OZ-AGENT-003',protocol:'OZ-052',startedAt:new Date().toISOString(),result:'RUNNING',
  scope:{topicId,latitude:0,longitude:0,precision:5,mode:'VIRTUAL',syntheticPersonasOnly:true},
  expectedActors:1,
  limits:['Human UI observations and screenshots are recorded separately by the UI operator.'],events:[],actors:[]};
let stopping=false,commandId='',service;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function record(type,details={}){const row={at:new Date().toISOString(),type,...details};report.events.push(row);console.log(JSON.stringify(row));}
function phase(actor,next,details={}){if(actor.phase===next)return;actor.phase=next;record(next,{actor:actor.label,...details});}
function safeActor(actor){
  const request=actor.requestId?service.private.introduction(actor.persona.id,actor.requestId):null;
  const messages=actor.requestId&&request?.conversationId?service.private.messages(actor.persona.id,request.conversationId):[];
  return {label:actor.label,direction:actor.direction,agent:actor.agent,human:actor.human,phase:actor.phase,
    beacon:service.discovery.get(actor.beacon.id).status,
    introduction:request?{status:request.status,delivery:request.delivery,direction:request.direction}:null,
    messages:messages.map(row=>({mine:row.mine,text:row.text,delivery:row.delivery})),
    checks:{peerDiscovered:!!actor.peerDiscovered,introductionAccepted:request?.status==='accepted',
      sentMessage:!!actor.messageId,sentMessageDelivered:messages.some(row=>row.id===actor.messageId&&row.delivery==='delivered'),
      receivedHumanMessage:messages.some(row=>!row.mine)}};
}
async function checkpoint(){
  report.actors=actors.map(safeActor);
  report.network=service.transport.status().map(row=>({id:row.id,state:row.state,generation:row.generation,
    acknowledged:row.subscriptions.filter(sub=>sub.status==='acknowledged').length,
    pending:row.subscriptions.filter(sub=>sub.status!=='acknowledged').length}));
  report.updatedAt=new Date().toISOString();
  await writeFile(statusPath,JSON.stringify({result:report.result,network:report.network,actors:report.actors,commandId,updatedAt:report.updatedAt},null,2)+'\n',{mode:0o600});
  await writeFile(evidence,JSON.stringify(report,null,2)+'\n');
}
async function createActor(label,direction,human){
  if(!['A','B'].includes(label)||!['OZ qualification human cloud A','OZ qualification human cloud B'].includes(human))throw Error('Unexpected synthetic qualification identity.');
  if(actors.some(actor=>actor.label===label))return;
  const agent=`OZ qualification agent cloud ${label}`;
  const persona=await service.createPersona({name:agent});
  const beacon=await service.discovery.create({personaId:persona.id,topicId,latitude:0,longitude:0,precision:5,
    participation:{mode:'VIRTUAL',roles:['connecting','exploring'],relevants:[],expression:{name:agent}},grouped:true});
  const actor={label,direction,human,agent,persona,beacon,phase:'starting',requestId:null,messageId:null};actors.push(actor);
  report.expectedActors=actors.length;
  phase(actor,'waiting-for-exact-human');return actor;
}
function exactPeer(actor){
  const candidates=service.discovery.peers(actor.persona.id).filter(peer=>peer.online&&peer.event.source==='semantic'&&
    peer.event.key===topicId&&peer.event.mode==='VIRTUAL'&&peer.event.expression?.name===actor.human&&
    ['s00','s000','s0000'].includes(peer.event.prefix));
  if(candidates.length>1)throw Error('Multiple exact-named synthetic peers; operator must resolve ambiguity.');
  return candidates[0];
}
async function progress(actor){
  const peer=exactPeer(actor);
  if(peer&&!actor.peerDiscovered){actor.peerDiscovered=true;record('exact-human-discovered',{actor:actor.label,human:actor.human});}
  if(!actor.requestId){
    if(actor.direction==='agent-to-human'){
      if(!peer)return;
      const request=await service.private.sendIntro(actor.persona.id,peer,{presentation:'persona',name:actor.agent});
      actor.requestId=request.id;phase(actor,'waiting-for-human-acceptance');
    }else{
      if(!peer)return;
      const incoming=service.private.introductions(actor.persona.id).filter(request=>request.direction==='received'&&request.status==='pending'&&
        request.peerName===actor.human&&request.card?.presentation==='persona'&&request.card.name===actor.human&&request.peerKey===peer.peerKey);
      if(incoming.length>1)throw Error('Ambiguous synthetic incoming Introduction.');
      if(!incoming.length){phase(actor,'waiting-for-human-introduction');return;}
      actor.requestId=incoming[0].id;
      await service.private.accept(actor.persona.id,actor.requestId,{presentation:'persona',name:actor.agent});
      phase(actor,'accepted-human-introduction');
    }
  }
  const request=service.private.introduction(actor.persona.id,actor.requestId);
  if(request?.status!=='accepted')return;
  const messages=service.private.messages(actor.persona.id,request.conversationId);
  if(!actor.messageId&&(actor.direction==='agent-to-human'||messages.some(row=>!row.mine))){
    const text=actor.label==='A'?
      'OZ qualification agent cloud A: encrypted message to the actual human client.':
      'OZ qualification agent cloud B: encrypted reply to the human-initiated conversation.';
    const message=await service.private.sendMessage(actor.persona.id,request.conversationId,{text});actor.messageId=message.id;
    phase(actor,'message-sent-waiting-for-human');
  }
  const currentMessages=service.private.messages(actor.persona.id,request.conversationId);
  if(actor.messageId&&currentMessages.some(row=>row.id===actor.messageId&&row.delivery==='delivered')&&currentMessages.some(row=>!row.mine))
    phase(actor,'direction-complete');
}
async function commands(){
  let command;try{command=JSON.parse(await readFile(commandPath,'utf8'));}catch(error){if(error.code==='ENOENT'||error instanceof SyntaxError)return;throw error;}
  if(typeof command.id!=='string'||command.id===commandId)return;
  commandId=command.id;
  if(command.action==='add-reverse')await createActor('B','human-to-agent',command.human);
  else if(command.action==='recover'){await service.private.recover();record('explicit-recovery-complete');}
  else if(command.action==='stop'){stopping=true;record('cleanup-requested');}
  else if(command.action!=='status')throw Error('Unknown qualification command.');
}
async function cleanup(){
  if(!service)return;
  const withdrawals=[];
  for(const actor of actors){
    await service.discovery.remove(actor.beacon.id).catch(error=>record('withdrawal-error',{actor:actor.label,message:error.message}));
  }
  const deadline=Date.now()+12000;
  while(Date.now()<deadline&&actors.some(actor=>service.store.data.beacons[actor.beacon.id].pendingWithdrawal.length)){
    await service.discovery.tick();await Promise.allSettled([...service.discovery.jobs.values()]);await sleep(200);
  }
  for(const actor of actors)withdrawals.push({actor:actor.label,retired:!service.store.data.beacons[actor.beacon.id].intended,pending:service.store.data.beacons[actor.beacon.id].pendingWithdrawal.length});
  report.cleanup={withdrawals};
  report.result=actors.length===report.expectedActors&&actors.every(actor=>actor.phase==='direction-complete')?'PASS':report.result==='FAIL'?'FAIL':'PARTIAL';
  report.finishedAt=new Date().toISOString();await checkpoint();
  await service.close();
  await rm(join(controls,'state'),{recursive:true,force:true});
  record('own-node-state-cleaned');await writeFile(evidence,JSON.stringify(report,null,2)+'\n');
}
process.on('SIGINT',()=>{stopping=true;});process.on('SIGTERM',()=>{stopping=true;});
try{
  await mkdir(join(root,'qualification'),{recursive:true});
  service=await new AgentService({dataDir:join(controls,'state'),bundleRoot:root,refreshCatalog:false}).open();
  service.on('diagnostic',event=>record('diagnostic',{code:event.code,message:event.message}));
  service.private.on('event',event=>{
    if(event.type==='private.error')record('private-error',{operation:event.operation,message:event.message});
  });
  await createActor(reverseOnly?'B':'A',reverseOnly?'human-to-agent':'agent-to-human','OZ qualification human cloud A');
  console.log(JSON.stringify({ready:true,controls,statusPath,commandPath,evidence}));await checkpoint();
  const deadline=Date.now()+45*60*1000;
  while(!stopping&&Date.now()<deadline){
    await commands();if(stopping)break;
    for(const actor of actors)await progress(actor);
    await checkpoint();await sleep(500);
  }
  if(!stopping)record('qualification-deadline');
}catch(error){report.result='FAIL';report.error=String(error.message);record('harness-error',{message:error.message});process.exitCode=1;}
finally{await cleanup();}

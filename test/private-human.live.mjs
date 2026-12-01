/**
 * Native-browser qualification, using the deployed human application's own
 * Persona, participation, INTRO, conversation, crypto and MQTT controllers.
 *
 * Preflight only (no live participation):
 *   node test/private-human.live.mjs
 * Full controlled live qualification:
 *   OZ_BROWSER_EXECUTABLE=/path/to/chromium node test/private-human.live.mjs --run
 *
 * Playwright is an optional qualification dependency, not a runtime dependency.
 * Install it separately or set OZ_PLAYWRIGHT_MODULE to its index.mjs. Use an
 * ordinary installed Chromium; this script never disables TLS or forges Origin.
 * The default endpoint is production. --run publishes only synthetic test
 * Personas at (0,0), introduces only this script's exact named peer, exchanges
 * fixed test messages, and withdraws each test participation in finally.
 *
 * This harness was syntax-checked but its browser path could not be executed in
 * the delivered environment: the installed Chromium launcher had no binary and
 * the standard Playwright download was denied. See the evidence JSON.
 */
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { AgentService } from '../src/service.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const output=resolve(process.env.OZ_HUMAN_EVIDENCE??join(root,'qualification/private-human-live.json'));
const appURL=process.env.OZ_HUMAN_APP_URL??'https://0pzhq.github.io/app/';
const run=process.argv.includes('--run');
const evidence={schema:1,product:'OZ-AGENT-003',test:'native-human-application-interoperability',startedAt:new Date().toISOString(),status:'running',requestedRun:run,applicationURL:appURL,topic:{id:'oz:od:40040103000000000',label:'Chess'},geography:{latitude:0,longitude:0,precision:5,reason:'The human client permits newly created Pins only up to precision 5.'},cases:[],qualification:{nativeBrowser:false,humanApplication:false,introBothDirections:false,recipientReceipts:false},errors:[]};
let browser,phase='browser-preflight';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(work,description,timeout=60000){
  const end=Date.now()+timeout;let last;
  while(Date.now()<end){try{const value=await work();if(value)return value;}catch(error){last=error;}await pause(200);}
  throw Error(description+' timed out'+(last?': '+last.message:''));
}
function diagnostic(error){
  let message=String(error?.message??error);
  for(const name of ['HTTPS_PROXY','HTTP_PROXY','https_proxy','http_proxy'])if(process.env[name])message=message.replaceAll(process.env[name],'[configured proxy]');
  return message.slice(0,6000);
}
async function loadPlaywright(){
  const modules=[process.env.OZ_PLAYWRIGHT_MODULE,'playwright',...(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES?[join(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES,'playwright/index.mjs')]:[]),'/opt/codex/runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs'].filter(Boolean);
  for(const module of modules){try{return await import(module.startsWith('/')?pathToFileURL(module).href:module);}catch{}}
  throw Error('Playwright is unavailable. Install optional qualification dependency playwright or set OZ_PLAYWRIGHT_MODULE.');
}
async function browserExecutable(chromium){
  if(process.env.OZ_BROWSER_EXECUTABLE)return process.env.OZ_BROWSER_EXECUTABLE;
  for(const candidate of [chromium.executablePath(),'/usr/bin/chromium','/usr/bin/chromium-browser'])try{await access(candidate);return candidate;}catch{}
  throw Error('No installed Chromium executable. Set OZ_BROWSER_EXECUTABLE after installing a browser.');
}

async function prepareHuman(context,name,caseEvidence){
  const page=await context.newPage();page.on('pageerror',error=>{if(caseEvidence.browserErrors.length<10)caseEvidence.browserErrors.push(diagnostic(error));});
  await page.goto(appURL,{waitUntil:'domcontentloaded',timeout:60000});
  await page.waitForFunction(()=>window.OZPrivate&&window.OZPeers?.currentOwner?.(),{},{timeout:60000});
  caseEvidence.application=await page.evaluate(()=>({url:location.href,selected:window.ozShipping?.selected,modules:performance.getEntriesByType('resource').map(e=>e.name).filter(name=>/\/(?:data|index|app)\.js(?:\?|$)/.test(name))}));
  // Invoke the real creation form. No direct writes to the browser's storage.
  await page.evaluate(()=>{location.hash='#personas';});
  await page.locator('#persona-name').fill(name);
  await page.locator('#new-persona').evaluate(form=>form.requestSubmit());
  await page.waitForFunction(name=>window.OZPeers?.currentOwner?.()?.name===name,name,{timeout:30000});
  const owner=await page.evaluate(()=>window.OZPeers.currentOwner());
  caseEvidence.human={id:owner.id,name:owner.name};
  const modules=caseEvidence.application.modules;
  const dataURL=modules.find(url=>/\/data\.js(?:\?|$)/.test(url));
  const indexURL=modules.find(url=>/\/index\.js(?:\?|$)/.test(url));
  assert.ok(dataURL&&indexURL,'Deployed human application data and index modules were not observed.');
  const body=await (await page.request.get(dataURL)).body();
  caseEvidence.application.dataSHA256=createHash('sha256').update(body).digest('hex');
  await page.evaluate(async({dataURL,indexURL,owner,topicId,topicLabel})=>{
    const data=await import(dataURL),core=await import(indexURL);
    if(!data.d?.enrol||!data.pins?.saveWithLock||!data.g?.status||!core.u)throw Error('The deployed human controller interface changed. Update this harness after source review.');
    await data.pins.init();
    // Select only the remote test Pin. A fresh context contains no prior user data.
    for(const pin of data.pins.list())if(pin.enabled)await data.pins.saveWithLock({...pin,enabled:false});
    const pin=await data.pins.saveWithLock({name:'OZ qualification remote test',lat:0,lon:0,precision:5,enabled:true});
    const topic=await core.u('semantic',topicId,topicLabel);
    const snapshot={pinIds:[pin.id],pinWorkspace:data.pins.workspaceId,pinMode:'custom',peerBinding:true,personaName:owner.name};
    await data.d.enrol(owner.id,topic,{mode:'VIRTUAL',roles:['exploring'],relevants:[],expression:{name:owner.name}},data.d.record(owner.id,topic)?.revision??0,()=>window.OZPeers.currentOwner()?.id===owner.id,undefined,snapshot);
    globalThis.__ozQualification={data,owner,topic,pin};
  },{dataURL,indexURL,owner,topicId:evidence.topic.id,topicLabel:evidence.topic.label});
  await until(()=>page.evaluate(()=>{
    const q=globalThis.__ozQualification,grant=q.data.d.record(q.owner.id,q.topic);
    return grant&&q.data.d.published053(grant);
  }),'Human participation publication');
  return {page,owner};
}

async function humanTarget(page,agentName){
  return until(()=>page.evaluate(async agentName=>{
    const owner=window.OZPeers.currentOwner();
    const peer=(await window.OZPeers.online(owner.id)).find(peer=>peer.name===agentName);
    if(!peer)return;
    const context=peer.contexts.find(context=>context.kind==='topic'&&context.key==='oz:od:40040103000000000'&&context.status==='current');
    if(!context)return;
    return window.OZPeers.selectTarget(owner.id,peer.peerId,context.contextId);
  },agentName),'Human discovery of this exact synthetic agent');
}

async function runCase(direction){
  const suffix=randomUUID().slice(0,8),agentName='OZ qualification agent '+suffix,humanName='OZ qualification human '+suffix;
  const item={direction,status:'running',browserErrors:[],checks:[],cleanup:{}};evidence.cases.push(item);
  const dataDir=await mkdtemp(join(tmpdir(),'oz-agent-human-'));
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  let service,beacon,human,persona;
  try{
    phase=direction+':agent-start';
    service=await new AgentService({dataDir,bundleRoot:root,refreshCatalog:false}).open();
    await until(()=>service.status().connected,'Agent network connection');
    persona=await service.createPersona({name:agentName});item.agent={id:persona.id,name:persona.name};
    assert.ok(service.catalog.get(evidence.topic.id),'Chess must resolve in bundled MAINSTREAM.');
    beacon=await service.discovery.create({personaId:persona.id,topicId:evidence.topic.id,latitude:0,longitude:0,precision:5,grouped:true,participation:{mode:'VIRTUAL',roles:['exploring'],relevants:[],expression:{name:agentName}}});
    await until(()=>service.discovery.get(beacon.id).status==='published','Agent participation publication');
    phase=direction+':human-start';human=await prepareHuman(context,humanName,item);
    evidence.qualification.humanApplication=true;
    const peer=await until(()=>service.discovery.peers(persona.id).find(peer=>peer.online&&peer.event.expression?.name===humanName),'Agent discovery of this exact synthetic human');
    const target=await humanTarget(human.page,agentName);
    assert.equal(target.event.expression.name,agentName);
    item.checks.push('Both actual applications discovered the other synthetic participant through GEO.');
    phase=direction+':introduction';let requestId;
    const card={presentation:'persona',name:humanName,moods:[],intentions:[],emojis:[]};
    if(direction==='agent-to-human'){
      requestId=(await service.private.sendIntro(persona.id,peer,{presentation:'persona',name:agentName})).id;
      await until(()=>human.page.evaluate(({owner,id})=>window.OZPrivate.request(owner,id)?.status==='pending',{owner:human.owner.id,id:requestId}),'Human receipt of agent INTRO');
      await human.page.evaluate(({owner,id,card})=>window.OZPrivate.resolveIntro(owner,id,'accept',card),{owner:human.owner.id,id:requestId,card});
      await until(()=>service.private.introduction(persona.id,requestId)?.status==='accepted','Agent receipt of human acceptance');
    }else{
      requestId=await human.page.evaluate(({owner,target,card})=>window.OZPrivate.sendIntro(owner,target,card),{owner:human.owner.id,target,card});
      await until(()=>service.private.introduction(persona.id,requestId)?.status==='pending','Agent receipt of human INTRO');
      await service.private.accept(persona.id,requestId,{presentation:'persona',name:agentName});
      await until(()=>human.page.evaluate(({owner,id})=>window.OZPrivate.request(owner,id)?.status==='accepted',{owner:human.owner.id,id:requestId}),'Human receipt of agent acceptance');
    }
    item.requestId=requestId;item.checks.push('INTRO was accepted by the recipient application and acceptance reached the sender application.');
    phase=direction+':messages';
    const agentText='OZ qualification: agent message '+suffix,humanText='OZ qualification: human reply '+suffix;
    const sent=await service.private.sendMessage(persona.id,requestId,agentText);
    await until(()=>human.page.evaluate(({owner,id,messageId,text})=>window.OZPrivate.conversation(owner,id)?.messages.some(message=>!message.mine&&message.id===messageId&&message.text===text),{owner:human.owner.id,id:requestId,messageId:sent.id,text:agentText}),'Human application received agent message');
    await until(()=>service.private.messages(persona.id,requestId).some(message=>message.id===sent.id&&message.delivery==='delivered'),'Authenticated human receipt reached agent');
    const humanMessageId=await human.page.evaluate(({owner,id,text})=>window.OZPrivate.chat(owner,id,'message',{text}),{owner:human.owner.id,id:requestId,text:humanText});
    await until(()=>service.private.messages(persona.id,requestId).some(message=>!message.mine&&message.id===humanMessageId&&message.text===humanText),'Agent received human application message');
    await until(()=>human.page.evaluate(({owner,id,messageId})=>window.OZPrivate.conversation(owner,id)?.messages.some(message=>message.id===messageId&&message.delivery==='Received by recipient'),{owner:human.owner.id,id:requestId,messageId:humanMessageId}),'Authenticated agent receipt reached human application');
    item.messages={agent:{id:sent.id,receipt:'delivered'},human:{id:humanMessageId,receipt:'Received by recipient'}};
    item.checks.push('Both messages were stored by the receiving application and returned authenticated recipient receipts.');
    item.network=service.transport.status().map(({id,state,generation})=>({id,state,generation}));
    item.status='passed';
  }catch(error){item.status='failed';item.failure={phase,message:diagnostic(error)};throw error;}
  finally{
    if(human)try{
      item.cleanup.humanWithdrawal=await human.page.evaluate(async()=>{const q=globalThis.__ozQualification,grant=q.data.d.record(q.owner.id,q.topic);return grant?await q.data.d.disconnect(q.owner.id,q.topic,grant.revision):true;});
    }catch(error){item.cleanup.humanError=diagnostic(error);}
    if(service&&beacon)try{
      await service.discovery.remove(beacon.id);
      await until(()=>!service.store.data.beacons[beacon.id].pendingWithdrawal.length,'Agent withdrawal',15000);
      item.cleanup.agentWithdrawal=true;
    }catch(error){item.cleanup.agentError=diagnostic(error);}
    await context.close().catch(error=>{item.cleanup.browserError=diagnostic(error);});
    if(service)await service.close().catch(error=>{item.cleanup.agentStopError=diagnostic(error);});
    await rm(dataDir,{recursive:true,force:true});
  }
  assert.equal(item.cleanup.humanWithdrawal,true,'Human withdrawal was not confirmed.');
  assert.equal(item.cleanup.agentWithdrawal,true,'Agent withdrawal was not confirmed.');
}

try{
  const {chromium}=await loadPlaywright();
  const executablePath=await browserExecutable(chromium);evidence.browserExecutable=executablePath;
  const proxy=process.env.HTTPS_PROXY??process.env.https_proxy;
  browser=await chromium.launch({executablePath,headless:true,args:['--no-sandbox','--disable-dev-shm-usage'],...(proxy?{proxy:{server:proxy}}:{})});
  evidence.browserVersion=browser.version();evidence.qualification.nativeBrowser=true;
  if(!run)evidence.status='preflight-passed-live-not-run';
  else{
    await runCase('agent-to-human');await runCase('human-to-agent');
    evidence.qualification.introBothDirections=true;evidence.qualification.recipientReceipts=true;evidence.status='passed';
  }
}catch(error){
  evidence.status=phase==='browser-preflight'?'blocked':'failed';evidence.errors.push({phase,message:diagnostic(error)});process.exitCode=1;
}finally{
  await browser?.close().catch(()=>{});
  evidence.finishedAt=new Date().toISOString();
  await mkdir(dirname(output),{recursive:true});await writeFile(output,JSON.stringify(evidence,null,2)+'\n');
  console.log(JSON.stringify({status:evidence.status,evidence:output,qualification:evidence.qualification,error:evidence.errors[0]?.message?.split('\n')[0]}));
}

#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { readFile, mkdir, open, unlink } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { AgentService, RELEASE } from './service.mjs';
import { serve } from './http.mjs';
import { atomicWrite } from './store.mjs';
import { Catalog } from './catalog.mjs';
import { describeDiscoveryLink } from './discovery-link.mjs';

const bundleRoot=dirname(dirname(fileURLToPath(import.meta.url)));
const args=process.argv.slice(2),command=args.shift()||'help';
function option(name,fallback){const position=args.indexOf('--'+name);if(position<0)return fallback;const value=args[position+1];if(value===undefined||value.startsWith('--'))throw Error(`--${name} needs a value.`);args.splice(position,2);return value;}
function flag(name){const position=args.indexOf('--'+name);if(position<0)return false;args.splice(position,1);return true;}
const dataDir=resolve(option('data-dir',process.env.OZ_AGENT_DATA_DIR||join(homedir(),'.oz-agent')));
const topicIdOption=option('topic-id',undefined),configFile=option('config',null),portOption=option('port',null),hostOption=option('host',null),offline=flag('offline');
let config={};if(configFile)config=JSON.parse(await readFile(resolve(configFile),'utf8'));
const port=Number(portOption??config.port??8787),host=hostOption??config.host??'127.0.0.1';
const output=value=>process.stdout.write(JSON.stringify(value,null,2)+'\n');
async function runtime(){return JSON.parse(await readFile(join(dataDir,'runtime.json'),'utf8'));}
async function call(method,path,input){
  const token=(await readFile(join(dataDir,'api-token'),'utf8')).trim();
  const info=await runtime();
  const target=new URL(path,info.url);if(target.origin!==new URL(info.url).origin)throw Error('API calls must remain on the local service.');
  const response=await fetch(target,{method,headers:{authorization:`Bearer ${token}`,...(input!==undefined?{'content-type':'application/json'}:{})},...(input!==undefined?{body:JSON.stringify(input)}:{}),signal:AbortSignal.timeout(35000)});
  const value=await response.json();if(!response.ok){const error=new Error(value.error?.message||`HTTP ${response.status}`);error.code=value.error?.code;throw error;}return value;
}
async function run(){
  if(command==='help'||command==='--help'||command==='-h'){
    process.stdout.write(`${RELEASE}\n\nnode client/oz.mjs start [--data-dir PATH] [--port 8787] [--config config.json] [--offline]\nnode client/oz.mjs up    [same options]    Start one background process\nnode client/oz.mjs status [--data-dir PATH]\nnode client/oz.mjs stop   [--data-dir PATH]\nnode client/oz.mjs call METHOD /v1/path [--json FILE|-] [--data-dir PATH]\nnode client/oz.mjs resolve-link TOKEN-OR-URL [--topic-id ID]   Read an OZD1 or OZD2 coordinate offline; connects to nothing\nnode client/oz.mjs version\n\n--json - reads a JSON body from stdin. API token is read from the data directory.\nThe background process has no external supervisor or inference dependency.\n`);return;
  }
  if(command==='version'){output({release:RELEASE,version:'0.4.0',protocol:'OZ-052',node:process.version});return;}
  if(command==='resolve-link'){
    const link=args.shift();if(link===undefined||args.length)throw Error('Use resolve-link TOKEN-OR-URL [--topic-id ID].');
    // Offline: the bundled, checksum-verified catalog only. No cache write, no network, no service.
    const catalog=new Catalog({bundledPath:join(bundleRoot,'catalog/mainstream.json.gz'),fetchImpl:async()=>{throw Error('Network access is disabled for resolve-link.');}});
    const loaded=await catalog.load().then(()=>catalog,()=>null);
    output(describeDiscoveryLink(link,loaded,{topicId:topicIdOption},'0.4.0'));return;
  }
  if(command==='start'){
    if(args.length)throw Error('Unknown command arguments: '+args.join(' '));
    const service=await new AgentService({dataDir,bundleRoot,servers:config.servers,catalogUrl:config.catalogUrl,geoip:config.geoip!==false,connect:!offline}).open();
    let api,stopping=false;
    const stop=async()=>{if(stopping)return;stopping=true;try{await api?.close();await service.close();await unlink(join(dataDir,'runtime.json')).catch(()=>{});process.exitCode=0;}catch(error){console.error(error.message);process.exitCode=1;}};
    service.on('diagnostic',event=>process.stderr.write(JSON.stringify({at:Date.now(),...event})+'\n'));
    try {api=await serve(service,{host,port,onStop:stop});await atomicWrite(join(dataDir,'runtime.json'),JSON.stringify({pid:process.pid,url:api.url,release:RELEASE,startedAt:Date.now()})+'\n');}
    catch(error){await service.close();throw error;}
    process.on('SIGINT',stop);process.on('SIGTERM',stop);
    output({release:RELEASE,pid:process.pid,url:api.url,dataDir,status:'started'});return;
  }
  if(command==='up'){
    try {const status=await call('GET','/v1/health');output({alreadyRunning:true,...status});return;}catch{}
    await mkdir(dataDir,{recursive:true,mode:0o700});const log=await open(join(dataDir,'service.log'),'a',0o600);
    const childArgs=[fileURLToPath(import.meta.url),'start','--data-dir',dataDir,'--host',host,'--port',String(port)];
    if(configFile)childArgs.push('--config',resolve(configFile));if(offline)childArgs.push('--offline');
    const child=spawn(process.execPath,childArgs,{detached:true,stdio:['ignore',log.fd,log.fd],windowsHide:true});child.unref();await log.close();
    for(let attempt=0;attempt<60;attempt++){
      await new Promise(resolve=>setTimeout(resolve,250));
      try{const info=await runtime();if(info.pid===child.pid){await call('GET','/v1/health');output({release:RELEASE,...info,status:'started'});return;}}catch{}
    }
    throw Error('Background startup did not complete. Inspect service.log in the data directory.');
  }
  if(command==='status'){output(await call('GET','/v1/health'));return;}
  if(command==='stop'){output(await call('POST','/v1/system/stop',{}));return;}
  if(command==='call'){
    const source=option('json',null),method=(args.shift()||'GET').toUpperCase(),path=args.shift();
    if(!path||args.length||!path.startsWith('/v1/'))throw Error('Use call METHOD /v1/path [--json FILE|-].');
    let input;
    if(source==='-'){let text='';for await(const chunk of process.stdin)text+=chunk;input=JSON.parse(text);}
    else if(source)input=JSON.parse(await readFile(source,'utf8'));
    else if(['POST','PATCH'].includes(method))input={};
    output(await call(method,path,input));return;
  }
  throw Error('Unknown command. Run node client/oz.mjs help.');
}
run().catch(error=>{process.stderr.write(JSON.stringify({error:error.code||'COMMAND_FAILED',message:error.message})+'\n');process.exitCode=1;});

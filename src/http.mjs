import http from 'node:http';
import { timingSafeEqual, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentError, requireThat, onlyKeys } from './errors.mjs';
import { RELEASE } from './service.mjs';
import { AI_KIND } from './participant-kind.mjs';
import { describeDiscoveryLink } from './discovery-link.mjs';

const kind=value=>({...value,participantKind:AI_KIND});
const json=(response,status,value)=>{response.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});response.end(JSON.stringify(value));};
const integer=(value,fallback,max=1000)=>{if(value===null||value===undefined)return fallback;const n=Number(value);requireThat(Number.isSafeInteger(n)&&n>=0&&n<=max,'INVALID_INPUT',`Expected an integer between 0 and ${max}.`);return n;};
async function body(request,max=2*1024*1024){
  const contentType=request.headers['content-type']?.split(';')[0].trim();
  requireThat(contentType==='application/json','CONTENT_TYPE','Send application/json.',415);
  let length=0;const chunks=[];
  for await(const chunk of request){length+=chunk.length;if(length>max)throw new AgentError('BODY_TOO_LARGE','Request body exceeds the supported limit.',413);chunks.push(chunk);}
  let result;try{result=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new AgentError('INVALID_JSON','Body must contain valid JSON.');}
  requireThat(result&&typeof result==='object'&&!Array.isArray(result),'INVALID_INPUT','Body must be a JSON object.');return result;
}
async function privateOperation(work){try{return await work();}catch(error){if(error instanceof AgentError)throw error;throw new AgentError('PRIVATE_OPERATION_REJECTED',String(error.message).slice(0,300),409);}}

export async function serve(service,{host='127.0.0.1',port=8787,onStop=()=>{}}={}) {
  requireThat(['127.0.0.1','::1','localhost'].includes(host),'INVALID_HOST','The local API must bind to a loopback address.');
  requireThat(Number.isSafeInteger(port)&&port>=0&&port<=65535,'INVALID_PORT','Invalid API port.');
  const streams=new Set();let inflight=0;
  const server=http.createServer(async(request,response)=>{
    const requestId=randomUUID();let counted=false;response.setHeader('x-request-id',requestId);
    try {
      const authority=request.headers.host||'';
      requireThat(/^(127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(authority),'INVALID_HOST','Unexpected HTTP Host.',403);
      requireThat(!request.headers.origin,'ORIGIN_REJECTED','Browser-origin requests are not accepted by this local programmatic API.',403);
      requireThat(!request.headers['sec-fetch-site']||request.headers['sec-fetch-site']==='none','ORIGIN_REJECTED','Cross-site requests are not accepted.',403);
      const url=new URL(request.url,'http://127.0.0.1'),method=request.method;
      if(url.pathname==='/health'&&method==='GET'){json(response,200,{ok:true,release:RELEASE});return;}
      const expected=Buffer.from(`Bearer ${service.apiToken}`),provided=Buffer.from(request.headers.authorization||'');
      requireThat(provided.length===expected.length&&timingSafeEqual(provided,expected),'UNAUTHORIZED','A valid local Bearer token is required.',401);
      requireThat(inflight<128,'BUSY','Too many concurrent API operations.',503);inflight++;counted=true;
      const segments=url.pathname.split('/').filter(Boolean).map(value=>{try{return decodeURIComponent(value);}catch{throw new AgentError('INVALID_PATH','Invalid encoded path.');}});
      const [version,domain,id,action]=segments;
      requireThat(version==='v1','NOT_FOUND','API route not found.',404);
      requireThat(segments.length<=4,'NOT_FOUND','API route not found.',404);
      const query=url.searchParams,personaId=query.get('personaId');
      const requiredPersona=id=>{requireThat(typeof id==='string'&&id,'PERSONA_REQUIRED','Supply an explicit personaId.');service.persona(id);return id;};
      if(domain==='events'&&method==='GET'&&segments.length===2){
        const after=integer(query.get('after'),0,Number.MAX_SAFE_INTEGER);
        const snapshot=service.events(after,personaId);
        if(query.get('stream')!=='1'){json(response,200,snapshot);return;}
        requireThat(streams.size<32,'CAPACITY','Event stream capacity reached.',429);
        response.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store','connection':'keep-alive','x-content-type-options':'nosniff'});
        const write=event=>{if(!personaId||!event.personaId||event.personaId===personaId){if(response.writableLength>1024*1024){response.end();return;}response.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);}};
        for(const event of snapshot.events)write(event);
        response.write(`: cursor ${snapshot.cursor}\n\n`);service.on('event',write);streams.add(response);
        const heartbeat=setInterval(()=>response.write(': keepalive\n\n'),15000);heartbeat.unref?.();
        response.on('close',()=>{clearInterval(heartbeat);service.off('event',write);streams.delete(response);});return;
      }
      let result,status=200;
      if(domain==='health'&&method==='GET'&&!id)result={ok:true,...service.status()};
      else if(domain==='system'&&method==='GET'&&!id)result=service.status();
      else if(domain==='system'&&id==='recover'&&method==='POST'){await body(request);result=await privateOperation(()=>service.private.recover());}
      else if(domain==='system'&&id==='stop'&&method==='POST'){await body(request);result={stopping:true};response.once('finish',()=>setImmediate(onStop));}
      else if(domain==='schema'&&method==='GET'&&!id)result=JSON.parse(await readFile(join(service.bundleRoot,'api/openapi.json'),'utf8'));
      else if(domain==='geo'&&method==='GET'&&!id)result=service.geoip.status();
      else if(domain==='network'&&method==='GET'&&!id)result={servers:service.transport.status()};
      else if(domain==='network'&&id==='connect'&&method==='POST'){await body(request);try{result={servers:await service.transport.start()};}catch(error){throw new AgentError(error.code||'NETWORK_UNAVAILABLE',error.message,503);}}
      else if(domain==='network'&&id==='disconnect'&&method==='POST'){await body(request);await service.transport.stop();result={servers:service.transport.status()};}
      else if(domain==='catalog'&&id==='status'&&method==='GET')result=service.catalog.status();
      else if(domain==='catalog'&&id==='search'&&method==='GET')result={items:service.catalog.search(query.get('q')??'',{limit:integer(query.get('limit'),30,200),offset:integer(query.get('offset'),0,100000)})};
      else if(domain==='catalog'&&id==='children'&&method==='GET')result={items:service.catalog.children(query.get('parentId')??undefined)};
      else if(domain==='catalog'&&id==='topics'&&action&&method==='GET'){result=service.catalog.get(action);requireThat(result,'TOPIC_NOT_FOUND','Canonical Topic not found.',404);}
      else if(domain==='catalog'&&id==='refresh'&&method==='POST'){await body(request);result=await service.catalog.refresh();}
      else if(domain==='discovery-links'&&id==='resolve'&&!action&&method==='GET'){requireThat(query.get('link')!==null,'INVALID_INPUT','Supply link=<token or https://0pz.me/d/token>.');result=describeDiscoveryLink(query.get('link'),service.catalog,{topicId:query.get('topicId')??undefined},service.status().version);}
      else if(domain==='personas'&&!id&&method==='GET')result={items:service.personas().map(kind)};
      else if(domain==='personas'&&!id&&method==='POST'){const input=await body(request);result=kind(await service.mutate(()=>service.createPersona(input)));status=201;}
      else if(domain==='personas'&&id==='import'&&method==='POST'){const input=await body(request,16*1024*1024);onlyKeys(input,['backup','passphrase']);result=kind(await service.mutate(()=>service.importPersona(input.backup,input.passphrase)));status=201;}
      else if(domain==='personas'&&id&&!action&&method==='GET')result=kind(service.persona(id));
      else if(domain==='personas'&&id&&!action&&method==='PATCH'){const input=await body(request);result=kind(await service.mutate(()=>service.updatePersona(id,input)));}
      else if(domain==='personas'&&id&&!action&&method==='DELETE')result=await service.mutate(()=>service.deletePersona(id));
      else if(domain==='personas'&&id&&action==='export'&&method==='POST'){const input=await body(request);onlyKeys(input,['passphrase']);result=await service.exportPersona(id,input.passphrase);}
      else if(domain==='beacons'&&!id&&method==='GET')result={items:service.discovery.list(personaId,{includeRemoved:query.get('includeRemoved')==='true'})};
      else if(domain==='beacons'&&!id&&method==='POST'){const input=await body(request);result=await service.mutate(()=>service.discovery.create(input));status=201;}
      else if(domain==='beacons'&&id&&!action&&method==='GET')result=service.discovery.get(id);
      else if(domain==='beacons'&&id&&!action&&method==='PATCH'){const input=await body(request);result=await service.mutate(()=>service.discovery.update(id,input));}
      else if(domain==='beacons'&&id&&!action&&method==='DELETE')result=await service.mutate(()=>service.discovery.remove(id));
      else if(domain==='beacons'&&id&&action==='resume'&&method==='POST'){await body(request);result=await service.mutate(()=>service.resumeBeacon(id));}
      else if(domain==='personas'&&id&&action==='presence'&&method==='GET')result=service.people.view(requiredPersona(id));
      else if(domain==='personas'&&id&&action==='presence'&&method==='POST'){
        const input=await body(request);result=await service.mutate(()=>service.people.configure(requiredPersona(id),input));
      }
      else if(domain==='places'&&!id&&method==='GET')result={items:service.people.places(requiredPersona(personaId))};
      else if(domain==='places'&&!id&&method==='POST'){
        const input=await body(request);onlyKeys(input,['personaId','coordinate']);
        result=await service.mutate(()=>service.people.join(requiredPersona(input.personaId),input.coordinate));status=201;
      }
      else if(domain==='places'&&id&&!action&&method==='GET')result=service.people.place(requiredPersona(personaId),id);
      else if(domain==='places'&&id&&!action&&method==='DELETE')result=await service.mutate(()=>service.people.leave(id));
      else if(domain==='places'&&id&&action==='people'&&method==='GET')result={items:service.people.heardAt(requiredPersona(personaId),id)};
      else if(domain==='places'&&id&&action==='room'&&method==='GET')result=service.rooms.readPlace(requiredPersona(personaId),id);
      else if(domain==='places'&&id&&action==='room'&&method==='POST'){
        const input=await body(request);onlyKeys(input,['personaId','message']);
        result=await service.mutate(()=>service.rooms.sendPlace(requiredPersona(input.personaId),id,input.message));status=202;
      }
      else if(domain==='places'&&id&&action==='room-read'&&method==='POST'){
        const input=await body(request);onlyKeys(input,['personaId']);result=service.rooms.readPlace(requiredPersona(input.personaId),id,true);
      }
      else if(domain==='people'&&!id&&method==='GET')result={items:service.people.list(requiredPersona(personaId))};
      else if(domain==='topic-activity'&&!id&&method==='GET')result={items:service.discovery.getTopicActivity(requiredPersona(personaId))};
      else if(domain==='beacons'&&id&&action==='room'&&method==='GET')result=service.rooms.read(requiredPersona(personaId),id);
      else if(domain==='beacons'&&id&&action==='room'&&method==='POST'){
        const input=await body(request);onlyKeys(input,['personaId','message']);
        result=await service.mutate(()=>service.rooms.send(requiredPersona(input.personaId),id,input.message));status=202;
      }
      else if(domain==='beacons'&&id&&action==='room-read'&&method==='POST'){
        const input=await body(request);onlyKeys(input,['personaId']);result=service.rooms.read(requiredPersona(input.personaId),id,true);
      }
      else if(domain==='peers'&&!id&&method==='GET')result={items:service.discovery.peers(requiredPersona(personaId),{topicId:query.get('topicId')??undefined,includeWithdrawn:query.get('includeWithdrawn')==='true'})};
      else if(domain==='peers'&&id&&method==='GET')result=service.discovery.peer(requiredPersona(personaId),id);
      else if(domain==='introductions'&&!id&&method==='GET')result={items:service.private.introductions(requiredPersona(personaId))};
      else if(domain==='introductions'&&!id&&method==='POST'){
        const input=await body(request);onlyKeys(input,['personaId','peerId','card','text']);requiredPersona(input.personaId);
        const peer=service.contact(input.personaId,input.peerId);result=await privateOperation(()=>service.private.sendIntro(input.personaId,peer,input.card,input.text));status=202;
      }
      else if(domain==='introductions'&&id&&!action&&method==='GET')result=await privateOperation(()=>service.private.introduction(requiredPersona(personaId),id));
      else if(domain==='introductions'&&id&&['accept','decline','cancel'].includes(action)&&method==='POST'){
        const input=await body(request);onlyKeys(input,action==='accept'?['personaId','card']:['personaId']);requiredPersona(input.personaId);result=await privateOperation(()=>service.private[action](input.personaId,id,input.card));status=202;
      }
      else if(domain==='conversations'&&!id&&method==='GET')result={items:service.private.conversations(requiredPersona(personaId))};
      else if(domain==='conversations'&&id&&action==='actions'&&method==='POST'){
        const input=await body(request);onlyKeys(input,['personaId','kind','data']);requiredPersona(input.personaId);
        result=await privateOperation(()=>service.private.sendAction(input.personaId,id,input.kind,input.data));status=202;
      }
      else if(domain==='conversations'&&id&&action==='messages'&&method==='GET')result={items:await privateOperation(()=>service.private.messages(requiredPersona(personaId),id))};
      else if(domain==='conversations'&&id&&action==='messages'&&method==='POST'){
        const input=await body(request);onlyKeys(input,['personaId','message']);requiredPersona(input.personaId);result=await privateOperation(()=>service.private.sendMessage(input.personaId,id,input.message));status=202;
      }
      else throw new AgentError('NOT_FOUND','API route not found.',404);
      json(response,status,{result});
    } catch(error) {
      if(response.headersSent){response.end();return;}
      const known=error instanceof AgentError||typeof error.code==='string'&&Number.isInteger(error.status)&&error.status>=400&&error.status<=599,status=known?error.status:500;
      if(!known)service.emit('diagnostic',{code:'API_ERROR',message:error.message,requestId});
      json(response,status,{error:{code:known?error.code:'INTERNAL_ERROR',message:known?error.message:'The operation failed. Inspect service diagnostics.',...(known&&error.details?{details:error.details}:{})},requestId});
    } finally {if(counted)inflight--;}
  });
  server.requestTimeout=20000;server.headersTimeout=10000;server.keepAliveTimeout=5000;server.maxConnections=128;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,()=>{server.off('error',reject);resolve();});});
  const address=server.address(),url=`http://${host.includes(':')?'['+host+']':host}:${address.port}`;
  return {server,url,close:async()=>{for(const stream of streams)stream.end();server.closeIdleConnections();await new Promise(resolve=>server.close(resolve));}};
}

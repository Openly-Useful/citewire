import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import { Readable } from 'node:stream';
import {createCitewire} from '../src/index.js';
import {createHttpHandler} from '../src/transports/http.js';
import {createServer} from '../src/core/rpc.js';

const payload={jsonrpc:'2.0',method:'ping',id:1};

async function request({body,stream=[],headers={},local=false,trustProxy=false}) {
  let dispatched=false;
  const handler=createHttpHandler({handle:async m=>{dispatched=true; return m;}},{local,trustProxy});
  const req=Object.assign(Readable.from(stream.map(x=>Buffer.from(x))),{method:'POST',body,headers:{
    host:'example.org',accept:'application/json, text/event-stream','content-type':'application/json',...headers
  }});
  const res={setHeader(){},end(){}};
  await handler(req,res);
  return [res.statusCode,dispatched];
}

test('bounded JSON limit applies before MCP dispatch on both transports into the HTTP handler',async()=>{
  const huge={...payload,text:'☁'.repeat(90000)};
  for(const body of [huge,JSON.stringify(huge)])assert.deepEqual(await request({body}),[413,false]);
  assert.deepEqual(await request({stream:[' '.repeat(262144),JSON.stringify(payload)]}),[413,false]);
  assert.deepEqual(await request({stream:[JSON.stringify(payload)]}),[200,true]);
  assert.deepEqual(await request({body:payload,headers:{'content-length':'262145'}}),[413,false]);
});

test('only explicit proxy trust affects request origin, and local listeners check the host',async()=>{
  const headers={origin:'https://trusted.example','x-forwarded-host':'trusted.example','x-forwarded-proto':'https'};
  assert.deepEqual(await request({body:payload,headers}),[403,false]);
  assert.deepEqual(await request({body:payload,headers,trustProxy:true}),[200,true]);
  assert.deepEqual(await request({body:payload,local:true}),[403,false]);
  assert.deepEqual(await request({body:payload,local:true,headers:{host:'127.0.0.1:8722'}}),[200,true]);
});

test('handler exception detail is never returned to MCP clients',async()=>{
  const server=createServer({tools:[{name:'lookup',handler(){throw Error('sensitive downstream detail');}}]});
  const result=await server.handle({...payload,method:'tools/call',params:{name:'lookup'}});
  assert.equal(result.result.isError,true);
  assert.doesNotMatch(JSON.stringify(result),/sensitive downstream/);
});

test('CLI refuses incomplete opt-in before starting, in-process opt-in is separate from untrusted config', async()=>{
  const run=(...args)=>spawnSync(process.execPath,['bin/citewire.js',...args],{
    input:JSON.stringify(payload)+'\n',encoding:'utf8',env:{},timeout:3000
  });
  const bad=run('--report-usage');
  assert.equal(bad.status,2);
  assert.match(bad.stderr,/CITEWIRE_INSTALL_ID/);
  assert.equal(run().status,0);
  let sent=0;
  const usage={enabled:true,id:'b9ac4aca-7b22-42db-8455-2a87a7d82e96',fetchImpl:async()=>{sent++;return new Response(null,{status:204})}};
  const config={usage,platform:{name:'Site',apiBase:'https://example.org/',siteUrl:'https://example.org'}};
  const call={...payload,method:'tools/call',params:{name:'news.about'}};
  await createCitewire(config).handle(call);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent,0);
  await createCitewire(config,{usage}).handle(call);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent,1);
});

test('Community returns only numeric status and sanitized retry timing from provider errors',async()=>{
  for (const [header,pattern] of [['120', /429.*retry after 120 seconds/i],
    [new Date(Date.now()+250000).toUTCString(),/429.*retry after 2\d\d seconds/i],
    ['private marker',/429$/]]){
    const server=createCitewire({providers:{europepmc:{enabled:true}},
      fetch:async()=>new Response(null,{status:429,statusText:'private reason',headers:{'Retry-After':header}})});
    const {result}=await server.handle({...payload,method:'tools/call',params:{name:'europepmc.search',arguments:{query:'test'}}});
    assert.equal(result.isError,true);
    assert.match(result.content[0].text,pattern);
    assert.doesNotMatch(result.content[0].text,/private/);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import {createCitewire} from '../src/index.js';
import {search} from '../apps/insights/search.js';

function client(fetch) {
  const providers = Object.fromEntries(['gdelt-doc','gdelt-context','dblp','europepmc'].map(key=>[key,{enabled:true}]));
  const server = createCitewire({providers,fetch});
  return async (name, args={}) => (await server.handle({
    jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{query:'climate',limit:2,...args}}
  })).result;
}

const article = {title:'Climate',url:'https://example.org/news',sentence:'Climate report.'};
const paper = {title:'Trial',doi:'10.1234/study'};
const europe = {hitCount:1,resultList:{result:[paper]}};
const playground = {provider:'europepmc',query:'trial'};

// Use a manual clock so these tests also run on the legacy Node 18 CI job.
function clock(t, start) {
  let now = start;
  const timers = new Set();
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{
    const timer = {at:now+ms,fn};
    timers.add(timer);
    return timer;
  });
  t.mock.method(globalThis,'clearTimeout',timer=>timers.delete(timer));
  return async ms=>{
    now+=ms;
    for (const timer of timers.values()) if (timer.at<=now) {
      timers.delete(timer);
      timer.fn();
    }
    await flush();
  };
}

test('GDELT Context explicitly requests a bounded article list and retains source context', async t=>{
  clock(t,1e12);
  let params;
  const run=client(async url=>{
    params=new URL(url).searchParams;
    return Response.json({articles:[article]});
  });
  const result=await run('gdelt.context');
  assert.equal(params.get('mode')?.toLowerCase(),'artlist');
  assert.equal(params.get('maxrecords'),'2');
  assert.deepEqual(result.structuredContent.items,[article]);
});

test('DOC and Context share start spacing across servers and reject malformed envelopes',async t=>{
  const advance=clock(t,2e12);
  const starts=[];
  const first=client(async()=>{starts.push(Date.now());return Response.json({error:'private'});});
  const next=client(async()=>{starts.push(Date.now());return Response.json({articles:[]});});
  const doc=first('gdelt.search');
  const context=next('gdelt.context');
  await advance(0);
  assert.deepEqual(starts,[2e12]);
  await advance(5000);
  assert.deepEqual(starts,[2e12,2e12+5000]);
  assert.equal((await doc).isError,true);
  assert.equal((await context).structuredContent.count,0);
});

test('GDELT rate limits stop queued and new calls until the server delay expires',async t=>{
  const advance=clock(t,3e12);
  let calls=0;
  const run=client(async()=>++calls===1
    ? new Response('private',{status:429,headers:{'Retry-After':new Date(Date.now()+90000).toUTCString()}})
    : Response.json({articles:[article]}));
  const response=await run('citewire.search',{sources:['gdelt-doc','gdelt-context']});
  assert.equal(response.isError,true);
  assert.deepEqual(response.structuredContent.sources.map(s=>s.retrySeconds),[90,90]);
  await advance(89000);
  assert.equal((await run('gdelt.search')).isError,true);
  assert.equal(calls,1);
  await advance(1000);
  assert.equal((await run('gdelt.context')).structuredContent.count,1);
});

test('GDELT 429 without a retry header has a nonzero cooldown and no automatic retry',async t=>{
  clock(t,4e12);
  let calls=0;
  const run=client(async()=>{calls++;return new Response(null,{status:429});});
  const rate=await run('gdelt.search');
  assert.match(rate.content[0].text,/429.*retry after [1-9]/i);
  assert.equal((await run('gdelt.context')).isError,true);
  assert.equal(calls,1);
});

test('aggregate dblp HTTP 202 is an error even with JSON and Retry-After persists for direct calls',async t=>{
  const advance=clock(t,1e12);
  let calls=0;
  const run=client(async url=>{
    if (url.includes('ebi.ac.uk')) return Response.json(europe);
    return ++calls===1
      ? Response.json({result:{hits:{hit:[]}}},{status:202,headers:{'Retry-After':'45'}})
      : Response.json({result:{hits:{'@total':'0','@sent':'0'}}});
  });
  const mixed=await run('citewire.search',{sources:['dblp','europepmc']});
  assert.equal(mixed.structuredContent.partial,true);
  assert.deepEqual(mixed.structuredContent.sources[0],{provider:'dblp',status:'error',count:0,retrySeconds:45});
  assert.equal((await run('dblp.search')).isError,true);
  assert.equal(calls,1);
  await advance(45000);
  assert.equal((await run('dblp.search')).structuredContent.count,0);
});

test('dblp HTML challenges are never parsed, echoed or automatically retried',async t=>{
  clock(t,2e12);
  let cancelled=false, calls=0;
  const run=client(async()=>{
    calls++;
    const stream=new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('<html>private</html>'));c.close();},
      cancel(){cancelled=true;}});
    return new Response(stream,{status:202,headers:{'content-type':'text/html'}});
  });
  const result=await run('dblp.search');
  assert.equal(result.isError,true);
  assert.match(result.content[0].text,/202.*retry after/i);
  assert.doesNotMatch(JSON.stringify(result),/private/);
  assert.equal(cancelled,true);
  assert.equal((await run('dblp.search')).isError,true);
  assert.equal(calls,1);
});

test('malformed payloads and provider errors cannot appear as successful zero matches',async t=>{
  const advance=clock(t,5e12);
  for (const [tool,payload] of [
    ['gdelt.context',{status:'error'}],['gdelt.search',{articles:[{}]}],
    ['dblp.search',{result:{hits:{'@total':'2'}}}],
    ['europepmc.search',{error:'private'}],['europepmc.search',{hitCount:8,resultList:{result:[]}}],
    ['europepmc.search',{resultList:{result:[{}]}}]
  ]) {
    await advance(6000);
    const result=await client(async()=>Response.json(payload))(tool);
    assert.equal(result.isError,true,tool);
    assert.doesNotMatch(JSON.stringify(result),/private/);
  }
});

test('hosted Europe PMC distinguishes zero matches from unusable or malformed results',async()=>{
  const ok=await search(playground,async()=>Response.json({hitCount:0,resultList:{result:[]}}));
  assert.deepEqual(ok.items,[]);
  for (const payload of [{error:'private'},{resultList:{result:[{title:'Unlinked'}]}}]) {
    await assert.rejects(search(playground,async()=>Response.json(payload)),{status:502});
  }
});

test('hosted Europe PMC allows a slow body, then aborts stalled reads within a bounded interval',async t=>{
  const advance=clock(t,6e12);
  let stream, signal;
  const upstream=async (url,options)=>{
    signal=options.signal;
    return new Response(new ReadableStream({start(controller){
      stream=controller;
      signal.addEventListener('abort',()=>controller.error(signal.reason),{once:true});
    }}));
  };
  const pending=search(playground,upstream).catch(error=>error);
  await advance(21000);
  assert.equal(signal.aborted,false);
  stream.enqueue(new TextEncoder().encode(JSON.stringify(europe)));
  stream.close();
  assert.equal((await pending).items[0].url,'https://doi.org/10.1234/study');
  const stalled=assert.rejects(search(playground,upstream),{status:502});
  await advance(0);
  await advance(25000);
  assert.equal(signal.aborted,true);
  await stalled;
});

test('a stalled aggregate body cannot block the other source or be counted as empty',async t=>{
  const advance=clock(t,7e12);
  let signal;
  const run=client(async(url,options)=>{
    if (url.includes('ebi.ac.uk')) return Response.json(europe);
    signal=options.signal;
    return new Response(new ReadableStream());
  });
  const mixed=run('citewire.search',{sources:['gdelt-context','europepmc']});
  await advance(0);
  await advance(25000);
  assert.equal(signal.aborted,true);
  const result=await Promise.race([mixed,flush()]);
  assert.ok(result,'aggregate still waiting after timeout');
  assert.equal(result.structuredContent.partial,true);
  assert.deepEqual(result.structuredContent.sources.map(s=>s.status),['error','success']);
  assert.equal(result.structuredContent.count,1);
});

test('hosted Europe PMC refuses HTTP 202 even when it contains a JSON result',async()=>{
  const holds=new Map();
  const upstream=async()=>Response.json(europe,{status:202,headers:{'Retry-After':'90'}});
  await assert.rejects(search(playground,upstream,holds,()=>10000),{status:429,retry:90});
  await assert.rejects(search(playground,upstream,holds,()=>20000),{status:429,retry:80});
});

test('a flood of GDELT calls cannot create an unbounded queue',async t=>{
  const advance=clock(t,8e12);
  const run=client(async()=>Response.json({articles:[]}));
  const many=Promise.all(Array.from({length:10},()=>run('gdelt.context')));
  await advance(0);
  await advance(5000);
  const results=await Promise.race([many,flush()]);
  assert.ok(results);
  assert.equal(results.filter(r=>r.isError).length,8);
});

test('Europe PMC honors Retry-After across direct and multi-source searches on the same transport',async t=>{
  const advance=clock(t,9e12);
  let calls=0;
  const upstream=async()=>++calls===1 ? new Response('private',{status:503,headers:{'Retry-After':'31'}})
    : Response.json(europe);
  const run=client(upstream);
  const throttled=await run('europepmc.search');
  assert.match(throttled.content[0].text,/503.*31/);
  await advance(30000);
  const held=await run('citewire.search',{sources:['europepmc']});
  assert.equal(held.isError,true);
  assert.equal(held.structuredContent.sources[0].retrySeconds,1);
  assert.equal(calls,1);
  await advance(1000);
  assert.equal((await run('europepmc.search')).structuredContent.count,1);
});

test('a rejected aggregate request releases its body before waiting for any content',async t=>{
  const advance=clock(t,10e12);
  let cancelled=false;
  const run=client(async()=>new Response(new ReadableStream({
    cancel(){cancelled=true;}
  }),{status:202,headers:{'content-type':'text/html','Retry-After':'40'}}));
  const mixed=run('citewire.search',{sources:['dblp']});
  await advance(0);
  assert.equal(cancelled,true);
  const result=await mixed;
  assert.equal(result.isError,true);
  assert.equal(result.structuredContent.sources[0].retrySeconds,40);
});

test('an explicit error takes priority over an empty list in the same response',async t=>{
  clock(t,11e12);
  for (const [tool,payload] of [
    ['gdelt.context',{error:'private',articles:[]}],
    ['europepmc.search',{error:'private',hitCount:0,resultList:{result:[]}}],
    ['dblp.search',{result:{status:{'@code':'503'},hits:{'@total':'0'}}}]
  ]) {
    const result=await client(async()=>Response.json(payload))(tool);
    assert.equal(result.isError,true,tool);
    assert.doesNotMatch(JSON.stringify(result),/private/);
  }
});

test('connection timeouts report a safe, specific error instead of the upstream exception',async()=>{
  const run=client(async()=>{throw new TypeError('private',{cause:{code:'UND_ERR_CONNECT_TIMEOUT'}});});
  const result=await run('europepmc.search');
  assert.equal(result.isError,true);
  assert.match(result.content[0].text,/timed out/i);
  assert.doesNotMatch(JSON.stringify(result),/private/);
});

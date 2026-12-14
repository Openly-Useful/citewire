import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import {coverageTool} from '../preview/coverage.js';
import {tools as contextTools} from '../src/providers/gdelt-context.js';

const providers={'gdelt-doc':{enabled:true}};
const run=fetch=>coverageTool({providers,fetch}).handler({query:'climate'});
const day={date:'20261201T000000Z',value:5,norm:100};
const data={timeline:[{series:'Article Count',data:[day]}]};

function clock(t) {
  let now=Date.parse('2026-12-14');
  const timers=new Set();
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>{
    const timer={fn,at:now+ms};
    timers.add(timer);
    return timer;
  });
  t.mock.method(globalThis,'clearTimeout',timer=>timers.delete(timer));
  return async ms=>{
    now+=ms;
    for(const timer of timers) if(timer.at<=now) {
      timers.delete(timer);
      timer.fn();
    }
    await flush();
  };
}

test('a plain keyword requests raw daily counts for two complete weeks',async t=>{
  clock(t);
  let query;
  const result=await run(async url=>{query=new URL(url).searchParams;return Response.json(data);});
  assert.equal(query.get('query'),'climate');
  assert.equal(query.get('mode').toLowerCase(),'timelinevolraw');
  assert.equal(query.get('startdatetime'),'20261130000000');
  assert.equal(query.get('enddatetime'),'20261213235959');
  assert.equal(result.structuredContent.daily[1].sharePct,5);
});

test('error envelopes and unfinished upstream jobs cannot be counted as coverage',async t=>{
  const advance=clock(t);
  for(const response of [
    Response.json({...data,error:'private'}),
    Response.json({...data,status:'error'}),
    Response.json(data,{status:202}),
  ]) {
    const pending=run(async()=>response);
    await advance(0);
    await advance(5000);
    const reply=await pending;
    assert.equal(reply.isError,true);
    assert.doesNotMatch(JSON.stringify(reply),/private|https:|climate/);
  }
});

test('a stalled timeline body times out safely without retrying',async t=>{
  const advance=clock(t);
  await advance(100000);
  let signal,calls=0;
  const pending=run(async(url,options)=>{
    calls++;
    signal=options.signal;
    return new Response(new ReadableStream());
  });
  await advance(0);
  await advance(15000);
  assert.equal(signal.aborted,false);
  await advance(10000);
  assert.equal(signal.aborted,true);
  const result=await pending;
  assert.equal(result.isError,true);
  assert.match(result.content[0].text,/timed out/i);
  assert.equal(calls,1);
});

test('a 429 without Retry-After blocks other GDELT tools until the hold ends',async t=>{
  const advance=clock(t);
  await advance(200000);
  let calls=0;
  const response=await run(async()=>{calls++;return new Response('private',{status:429});});
  assert.match(response.content[0].text,/429.*60 seconds/);
  const context=contextTools({fetch:async()=>{calls++;return Response.json({articles:[]});}})[0];
  await assert.rejects(context.handler({query:'climate'}),{retry:60});
  assert.equal(calls,1);
  await advance(60000);
  assert.equal((await context.handler({query:'climate'})).structuredContent.count,0);
});

test('coverage preserves long provider delays and suppresses duplicate traffic',async t=>{
  const advance=clock(t);
  await advance(300000);
  let calls=0;
  const fetch=async()=>{calls++;return new Response('private',{status:503,headers:{'Retry-After':'120'}});};
  assert.match((await run(fetch)).content[0].text,/503.*120/);
  await advance(15000);
  assert.match((await run(fetch)).content[0].text,/105 seconds/);
  assert.equal(calls,1);
});

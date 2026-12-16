import test from 'node:test';
import assert from 'node:assert/strict';
import {createCitewire} from '../src/index.js';
import {createPreview} from '../preview/index.js';

const email='maintainer@example.test';
const config={providers:{crossref:{enabled:true,mailto:email}}};
const claim={doi:'https://doi.org/10.1001/MY-DOI',title:'Energy: a review',year:2024,firstAuthor:'Smith'};
const evidence={DOI:'10.1001/my-doi',title:['Energy: A Review'],published:{'date-parts':[[2024,5]]},
  author:[{family:'Smith',given:'Jane'}],abstract:'private paper body'};
const work=(message=evidence)=>({status:'ok','message-type':'work',message});
async function verify(s,args=claim) {
  const reply=await s.handle({jsonrpc:'2.0',method:'tools/call',id:1,params:{name:'citewire.verify',arguments:args}});
  return reply.result;
}
function host(fetch){return createCitewire({...config,fetch});}

test('verification requires an enabled Crossref with a contact and appears once in each server',()=>{
  for(const create of [createCitewire,createPreview]){
    const tools=c=>create(c).tools.filter(t=>t.name==='citewire.verify');
    assert.equal(tools({}).length,0);
    for (const crossref of [{enabled:false,mailto:email},{enabled:true},{enabled:true,mailto:'bad'}]){
      assert.equal(tools({providers:{crossref}}).length,0);
    }
    assert.equal(tools(config).length,1);
    assert.equal(tools(config)[0].annotations.readOnlyHint,true);
  }
  assert(!createCitewire(config).tools.some(t=>t.name==='citewire.coverage'));
});

test('DOI verification checks supplied fields, confines upstream data and never verifies a claim',async()=>{
  const calls=[];
  const s=await host(async(url,opts)=>{
    calls.push([new URL(url),opts]);
    return Response.json(work());
  });
  const result=await verify(s);
  assert.equal(result.structuredContent.status,'metadata_match');
  assert.equal(calls[0][0].origin,'https://api.crossref.org');
  assert.equal(decodeURIComponent(calls[0][0].pathname),'/works/10.1001/my-doi');
  assert.equal(calls[0][0].searchParams.get('mailto'),email);
  assert(!calls[0][0].href.includes('Energy'));
  assert.equal(calls[0][1].redirect,'error');
  assert.equal(calls[0][1].credentials,'omit');
  assert.equal(calls[0][1].referrerPolicy,'no-referrer');
  assert.deepEqual([...calls[0][0].searchParams],[['mailto',email]]);
  assert.doesNotMatch(JSON.stringify(calls[0][1]),/Smith|Energy|2024/);
  assert.doesNotMatch(JSON.stringify(result),/private paper|maintainer@/);
  const mismatch=await verify(s,{...claim,year:2023,firstAuthor:'Jones',title:'Unrelated'});
  assert.equal(mismatch.structuredContent.status,'mismatch');
  assert.deepEqual(mismatch.structuredContent.mismatches.sort(),['firstAuthor','title','year']);
  const only=await verify(s,{doi:claim.doi});
  assert.equal(only.structuredContent.status,'doi_found');
});

test('missing metadata, unknown DOIs, timeouts and unsafe input cannot yield a match',async()=>{
  for (const [data,expected] of [
    [{...evidence,author:[]},'incomplete'],[{...evidence,DOI:'10.1200/other'},'mismatch'],
    [{...evidence,title:[]},'incomplete'],[{...evidence,title:'Energy: A Review'},'incomplete'],
    [{...evidence,published:{'date-parts':[{'0':2024}]}},'incomplete']]) {
    const s=await host(async()=>Response.json(work(data)));
    assert.equal((await verify(s)).structuredContent.status,expected);
  }
  const absent=await host(async()=>new Response(null,{status:404}));
  assert.equal((await verify(absent)).structuredContent.status,'not_found');
  const timeout=await host(async()=>{throw Error('private')});
  const down=await verify(timeout);
  assert.equal(down.isError,true);
  assert.doesNotMatch(JSON.stringify(down),/private|not_found|metadata_match/);
  let attempted=0;
  const s=await host(async()=>{attempted++;throw Error()});
  for(const bad of [{},{doi:'10.1001/../something'},{doi:'10.1001/.'},{doi:'https://evil.example'}, {...claim,year:'bad'}, {...claim,url:'bad'}, {...claim,title:'  '}]){
    assert.equal((await verify(s,bad)).isError,true);
  }
  assert.equal(attempted,0);
});

test('provider throttling does not produce a fabricated reference or launch a second lookup',async()=>{
  let count=0;
  const s=await host(async()=>{count++;return new Response(null,{status:429,headers:{'retry-after':'90'}});});
  for(let i=0;i<2;i++){
    const res=await verify(s);
    assert.equal(res.isError,true);
    assert.match(res.content[0].text,/retry after/i);
  }
  assert.equal(count,1);
});

test('pending, partial and mislabeled responses never establish a DOI match',async()=>{
  for(const [status,type] of [[202,'application/json'],[206,'application/json'],[200,'text/html'],[200,'text/plain']]){
    const server=await host(async()=>new Response(JSON.stringify(work()),
      {status,headers:{'content-type':type}}));
    const result=await verify(server);
    assert.equal(result.isError,true,'Unexpected lookup result for '+status+' '+type);
    assert.doesNotMatch(JSON.stringify(result),/metadata_match|doi_found|not_found/);
  }
});

test('Crossref work media types work while failed or ambiguous envelopes stay inconclusive',async()=>{
  const server=await host(async()=>new Response(JSON.stringify({status:'ok','message-type':'work',message:evidence}),
    {headers:{'content-type':'application/vnd.crossref-api-message+json; charset=utf-8'}}));
  assert.equal((await verify(server)).structuredContent.status,'metadata_match');
  for(const body of [{...work(),status:'failed'},{...work(),'message-type':'work-list'},
      {status:'ok',message:evidence},{'message-type':'work',message:evidence},work([]),work({}),work({...evidence,DOI:'10.1001/..'})]){
    const result=await verify(await host(async()=>Response.json(body)));
    assert.equal(result.isError,true);
  }
});

test('ambiguous bibliographic fields cannot yield matches',async()=>{
  for (const [key,patch] of [
    ['title',{title:[...evidence.title,'Another title']}],
    ['year',{published:{'date-parts':[[2024],[2023]]}}],
    ['year',{published:{'date-parts':[[2024,13]]}}],
    ['year',{published:{'date-parts':[[2024,2,30]]}}],
    ['firstAuthor',{author:[{family:'Smith',sequence:'additional'},{family:'Jones',sequence:'first'}]}],
    ['firstAuthor',{author:[{family:'Smith',sequence:'first'},{family:'Jones',sequence:'first'}]}],
  ]){
    const result=await verify(host(async()=>Response.json(work({...evidence,...patch}))));
    assert.equal(result.structuredContent.status,'incomplete',key);
    assert.deepEqual(result.structuredContent.missing,[key]);
  }
  const result=await verify(host(async()=>Response.json(work({...evidence,title:['H₂O']}))),{...claim,title:'H2O'});
  assert.deepEqual(result.structuredContent.mismatches,['title']);
});

test('lookup errors, malformed bodies and timeouts are inconclusive and release the request slot',async()=>{
  const responses=[
    ()=>new Response('private',{status:503}),
    ()=>new Response('private',{headers:{'content-type':'application/json'}}),
    ()=>Response.json(work({...evidence,extra:'x'.repeat(1048576)})),
    ()=>{throw new DOMException('private','TimeoutError')}
  ];
  const server=host(async(url,{signal})=>{
    assert(signal instanceof AbortSignal);
    return responses.length ? responses.shift()() : Response.json(work());
  });
  for (let i=0;i<4;i++){
    const result=await verify(server);
    assert.equal(result.isError,true);
    assert.doesNotMatch(JSON.stringify(result),/private|not_found|metadata_match/);
  }
  assert.equal((await verify(server)).structuredContent.status,'metadata_match');
});

test('DOI lookups stay outside Community reporting even with host opt-in',async()=>{
  let reports=0;
  const usage={id:'dff63193-c8d0-40cd-b64b-27c30adb47f4',enabled:true,
    fetchImpl:async()=>{reports++;return new Response(null,{status:204})}};
  const server=createCitewire({...config,fetch:async()=>Response.json(work())},{usage});
  const init=await server.handle({jsonrpc:'2.0',method:'initialize',id:1});
  assert.match(init.result.instructions,/Optional usage reporting is enabled/);
  assert.equal((await verify(server)).structuredContent.status,'metadata_match');
  await new Promise(setImmediate);
  assert.equal(reports,0);
});

test('verification needs an explicit contact and never silently changes DOI characters',async()=>{
  for (const c of [Object.create(config),{providers:Object.create(config.providers)},
    {providers:{crossref:Object.create(config.providers.crossref)}},
    {providers:{crossref:{enabled:true,mailto:'https://user@example.test'}}}]){
    assert(!createCitewire(c).tools.some(t=>t.name==='citewire.verify'));
  }
  let calls=0;
  const server=host(async()=>{calls++;return Response.json(work({...evidence,DOI:'10.1001/k'}));});
  assert.equal((await verify(server,{doi:'10.1001/K'})).isError,true);
  assert.equal(calls,0);
});

test('a range response or mixed list and work cannot establish a match',async()=>{
  for (const response of [Response.json(work(),{headers:{'Content-Range':'bytes 0-99/10000'}}),
    Response.json(work({...evidence,items:[{DOI:'10.1001/other'}]}))]){
    assert.equal((await verify(host(async()=>response))).isError,true);
  }
});

test('pending work honors the retry interval and simultaneous lookups stay bounded',async()=>{
  let calls=0,finish;
  const pending=new Promise(resolve=>{finish=resolve});
  const server=host(async()=>{calls++;return pending});
  const first=verify(server);
  assert.equal((await verify(server)).isError,true);
  finish(new Response(null,{status:202,headers:{'retry-after':'60'}}));
  assert.equal((await first).isError,true);
  assert.equal((await verify(server)).isError,true);
  assert.equal(calls,1);
});

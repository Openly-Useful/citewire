import test from 'node:test';
import assert from 'node:assert/strict';
import {createCitewire} from '../src/index.js';
import {existsSync} from 'node:fs';

const email='maintainer@example.test';
const config={providers:{crossref:{enabled:true,mailto:email}}};
const claim={doi:'https://doi.org/10.1001/MY-DOI',title:'Energy: a review',year:2024,firstAuthor:'Smith'};
const evidence={DOI:'10.1001/my-doi',title:['Energy: A Review'],published:{'date-parts':[[2024,5]]},
  author:[{family:'Smith',given:'Jane'}],abstract:'private paper body'};
async function preview(options) {
  assert.ok(existsSync(new URL('../preview/index.js',import.meta.url)),'Missing preview entry point');
  const {createPreview}=await import('../preview/index.js');
  return createPreview(options);
}
async function verify(s,args=claim) {
  const reply=await s.handle({jsonrpc:'2.0',method:'tools/call',id:1,params:{name:'citewire.verify',arguments:args}});
  return reply.result;
}
function host(fetch){return preview({...config,fetch});}

test('preview tools require operator-selected providers and stay out of the 0.3 package',async()=>{
  const tools=s=>s.tools.map(t=>t.name);
  assert.deepEqual(tools(await preview({})),[]);
  assert(!tools(createCitewire(config)).includes('citewire.verify'));
  assert(!tools(await preview({providers:{crossref:{enabled:true}}})).includes('citewire.verify'));
  const s=await preview(config);
  assert(tools(s).includes('citewire.verify'));
  assert(!tools(s).includes('citewire.coverage'));
  const info=await s.handle({jsonrpc:'2.0',method:'initialize',id:1});
  assert.match(info.result.serverInfo.version,/^0\.4\.0-preview/);
});

test('DOI verification checks supplied fields, confines upstream data and never verifies a claim',async()=>{
  const calls=[];
  const s=await host(async(url,opts)=>{
    calls.push([new URL(url),opts.redirect]);
    return Response.json({message:evidence});
  });
  const result=await verify(s);
  assert.equal(result.structuredContent.status,'metadata_match');
  assert.equal(calls[0][0].origin,'https://api.crossref.org');
  assert.equal(decodeURIComponent(calls[0][0].pathname),'/works/10.1001/my-doi');
  assert.equal(calls[0][0].searchParams.get('mailto'),email);
  assert(!calls[0][0].href.includes('Energy'));
  assert.equal(calls[0][1],'error');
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
    const s=await host(async()=>Response.json({message:data}));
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
  for(const bad of [{doi:'https://evil.example'}, {...claim,year:'bad'}, {...claim,url:'bad'}, {...claim,title:'  '}]){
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
    const server=await host(async()=>new Response(JSON.stringify({message:evidence}),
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
  for(const body of [{status:'failed',message:evidence},{'message-type':'work-list',message:evidence}]){
    const result=await verify(await host(async()=>Response.json(body)));
    assert.equal(result.isError,true);
  }
});

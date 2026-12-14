import test from 'node:test';
import assert from 'node:assert/strict';
import {createCitewire} from '../src/index.js';
import {setImmediate as flush} from 'node:timers/promises';

const run = async (server, name, args) => (await server.handle({
  jsonrpc:'2.0', id:1, method:'tools/call', params:{name,arguments:args}
})).result;

// Advance fake GDELT traffic without sleeping through the real request interval.
let gdeltTime=Date.now();
function gdeltClock(t) {
  t.mock.method(Date,'now',()=>gdeltTime+=5000);
}

const query = 'offshore wind';
const config = {providers:{
  europepmc:{enabled:true}, openalex:{enabled:true}, 'gdelt-doc':{enabled:true},
  'gdelt-context':{enabled:true}, semanticscholar:{enabled:true}, dblp:{enabled:false}
}};
const search=(server,sources,extra={})=>run(server,'citewire.search',{query,sources,...extra});
const europe = {resultList:{result:[
  {title:'Offshore',doi:'10.1200/ABC',pubYear:'2025',authorString:'Lopez L, Smith A',journalTitle:'Energy'},
  {title:'More',doi:'10.1200/more'}
]}};

test('federated search requires explicit enabled sources and validates before dispatch',async()=>{
  let calls=0;
  const s=createCitewire({...config,fetch:async()=>{calls++;return Response.json(europe);}});
  assert.deepEqual(createCitewire({}).tools,[]);
  const tool=s.tools.find(t=>t.name==='citewire.search');
  assert.ok(tool);
  assert.ok(tool.inputSchema.properties.sources.items.enum.includes('europepmc'));
  assert(!tool.inputSchema.properties.sources.items.enum.includes('dblp'));
  for(const sources of [undefined, [], 'openalex', ['europepmc','dblp'],['openalex','openalex'],['unknown'],['__proto__']]){
    assert.equal((await search(s,sources)).isError,true);
  }
  for(const bad of [{query:''},{query:'x'.repeat(241)},{limit:0},{limit:'3'},{additional:true}])
    assert.equal((await search(s,['europepmc'],bad)).isError,true);
  assert.equal(calls,0);
  assert.equal((await search(s,['europepmc'])).structuredContent.count,2);
  assert.equal(calls,1);
});

test('result order follows caller ranking, preserving DOI lineage, limits and partial failures',async()=>{
  const calls=[];
  const s=createCitewire({...config,fetch:async url=>{
    const host=new URL(url).hostname; calls.push(host);
    if(host==='www.ebi.ac.uk') return Response.json(europe);
    if(host==='api.openalex.org')return Response.json({results:[
      {title:'Offshore',doi:'https://doi.org/10.1200/abc',id:'https://openalex.org/W1',publication_date:'2025-03-01'},
      {title:'Offshore',doi:'10.1200/DIFFERENT',id:'https://openalex.org/W2'}]});
    throw Error('private upstream exception');
  }});
  const result=await search(s,['openalex','semanticscholar','europepmc'],{limit:3});
  assert.equal(result.isError,false);
  const body=result.structuredContent;
  assert.equal(calls.length,3);
  assert.equal(body.count,3);
  assert.equal(body.partial,true);
  assert.deepEqual(body.sources.map(s=>s.status),['success','error','success']);
  assert.deepEqual(body.items.map(i=>i.doi),['10.1200/abc','10.1200/different','10.1200/more']);
  assert.deepEqual(body.items[0].sources.map(s=>s.provider),['openalex','europepmc']);
  assert.equal(body.items[0].url,'https://doi.org/10.1200/abc');
  assert.equal(body.items[0].venue,'Energy');
  assert.equal(body.items[0].year,2025);
  assert.ok(body.sources[0].termsNote);
  assert.doesNotMatch(JSON.stringify(body),/private upstream/);
  assert.equal((await search(s,['openalex','europepmc'],{limit:1})).structuredContent.items[0].sources.length,2);
});

test('tracking variations of one news link collapse but distinct story IDs survive', async t=>{
  gdeltClock(t);
  const s=createCitewire({...config,fetch:async url=>Response.json({articles:[
    {title:'Same',domain:'news.example',url:'https://news.example/a?id=1'+(url.includes('/context/')?'&utm_source=rss':'#top'),snippet:'secret'},
    {title:'Same',url:'https://news.example/a?id=2'},
    {title:'Unsafe',url:'javascript:alert(1)'}]})});
  const res=await search(s,['gdelt-doc','gdelt-context']);
  assert.equal(res.structuredContent.items.length,2);
  assert.equal(res.structuredContent.items[0].sources.length,2);
  assert.doesNotMatch(JSON.stringify(res),/secret|javascript:/);
});

test('a total outage is an error, while completed searches with no matches are empty',async()=>{
  const reports=[];
  const usage={enabled:true,id:'ac9d6da8-b483-4438-ad01-cc3455ac1684',
    fetchImpl:async(_,init)=>{reports.push(JSON.parse(init.body));return new Response(null,{status:204});}};
  const s=createCitewire({...config,fetch:async url=>url.includes('openalex')?
    Response.json({results:[]}):new Response('private',{status:429,headers:{'retry-after':'120'}})},{usage});
  const down=await search(s,['europepmc','semanticscholar']);
  assert.equal(down.isError,true);
  assert.match(down.content[0].text,/120/);
  assert.doesNotMatch(JSON.stringify(down),/private/);
  const empty=await search(s,['openalex']);
  assert.equal(empty.structuredContent.count,0);
  assert.equal(empty.isError,false);
  await flush();
  assert.deepEqual(reports.map(({tool,outcome})=>[tool,outcome]),[['citewire.search','error'],['citewire.search','empty']]);
  assert(!JSON.stringify(reports).includes(query));
});

test('export creates four local formats from linked records and keeps each RIS record intact',async()=>{
  const s=createCitewire({...config,fetch:async()=>Response.json(europe)});
  const results=await search(s,['europepmc']);
  assert.ok(results?.structuredContent);
  const items=results.structuredContent.items;
  for (const [format,matcher] of [['markdown',/\[Offshore\]\(/],['bibtex',/@\w+\{cw/],['ris',/TY  - /],['apa',/\(2025\)/]]) {
    const r=await run(s,'citewire.export',{format,items});
    assert.equal(r.isError,false);
    assert.equal(r.structuredContent.count,2);
    assert.match(r.structuredContent.text,matcher);
    assert.match(r.structuredContent.text,/10\.1200\/abc/i);
    if(format==='ris')assert.equal((r.structuredContent.text.match(/^ER  -/gm)||[]).length,2);
  }
});

test('exports reject malformed links, formats and field injection without fetching',async()=>{
  let calls=0;
  const s=createCitewire({...config,fetch:async()=>{calls++;throw Error('external');}});
  const item={title:'A [study] & B',url:'https://example.org/a',year:2025,authors:['Lee, Anna']};
  const exp=(items,format='ris')=>run(s,'citewire.export',{items,format});
  for (const items of [[],[{}],[{...item,title:'Injected\nER  -'}],[{...item,url:'javascript:x'}],[{...item,url:'https://user:key@example.org'}],[{...item,authors:['Jane\r\nTY  - BOOK']}],Array(26).fill(item)]) {
    assert.equal((await exp(items)).isError,true);
  }
  assert.equal((await exp([item],'html')).isError,true);
  assert.match((await exp([item],'markdown')).structuredContent.text,/\\\[study\\\]/);
  assert.equal(calls,0);
});

test('unified platform failures cancel the body without asking the adapter to parse it',async()=>{
  let cancelled=false;
  const body=new ReadableStream({cancel(){cancelled=true;}},{highWaterMark:0});
  const server=createCitewire({
    platform:{siteUrl:'https://news.example',apiBase:'https://news.example/api/news',name:'News'},
    fetch:async()=>({ok:false,body,status:502,headers:new Headers(),json(){throw Error('should not parse');}})
  });
  const result=await search(server,['platform']);
  assert.equal(result.isError,true);
  assert.equal(cancelled,true);
});

test('unified searches do not follow redirects or parse oversized provider bodies',async()=>{
  const server=createCitewire({...config,fetch:async(url,options)=>{
    if(options.redirect!=='error') return Response.json(europe);
    return Response.json({...europe,extra:'x'.repeat(2*1024*1024)});
  }});
  assert.equal((await search(server,['europepmc'])).isError,true);
});

test('DOI and primary link aliases collapse in either order without joining conflicting DOIs', async t=>{
  gdeltClock(t);
  const cfg={providers:{crossref:{enabled:true,mailto:'test@example.test'},'gdelt-doc':{enabled:true}}};
  const news='https://papers.example/source?id=39';
  const s=createCitewire({...cfg,fetch:async url=>url.includes('crossref') ?
    Response.json({message:{items:[{title:'Title',DOI:'10.1234/alpha',URL:news}]}}):
    Response.json({articles:[{title:'Title',url:news+'&utm_campaign=reading'}]})});
  for(const sources of [['crossref','gdelt-doc'],['gdelt-doc','crossref']]){
    const {items}= (await search(s,sources,{limit:1})).structuredContent;
    assert.equal(items.length,1);
    assert.equal(items[0].doi,'10.1234/alpha');
    assert.equal(items[0].sources.length,2);
  }
  const distinct=createCitewire({...cfg,fetch:async()=>Response.json({message:{
    items:['10.1234/alpha','10.1234/beta'].map(DOI=>({title:'Title',DOI,URL:news}))}})});
  assert.equal((await search(distinct,['crossref'])).structuredContent.count,2);
});

test('untrusted platform metadata cannot add unrelated fields or links to grouped results',async()=>{
  const s=createCitewire({platform:{name:'Example',siteUrl:'https://news.example',apiBase:'https://news.example/api'},
    fetch:async()=>Response.json({items:[{title:'Story',url:'https://news.example/story'}],
      termsNote:{body:'private'},attribution:{name:'Test',url:'file:/private',body:'private'}})});
  const r=await search(s,['platform']);
  assert.equal(r.structuredContent.count,1);
  assert.doesNotMatch(JSON.stringify(r),/private|file:/);
});

test('every accepted source URL fits the citation export budget even after URL encoding',async t=>{
  gdeltClock(t);
  const s=createCitewire({...config,fetch:async()=>Response.json({articles:[
    {title:'Overlong',url:'https://example.test/'+'語'.repeat(300)},
    {title:'Good',url:'https://example.test/文'}]})});
  const {items}= (await search(s,['gdelt-doc'])).structuredContent;
  assert.equal(items.length,1);
  assert.equal((await run(s,'citewire.export',{format:'ris',items})).isError,false);
});

test('result titles drop inline provider emphasis without deleting mathematical comparisons', async()=>{
  const s=createCitewire({...config, fetch:async()=>Response.json({resultList:{result:[
    {title:'<em>Cooling</em> at T < 10 and T > 30', doi:'10.1200/temp'}]}})});
  const hit=await search(s,['europepmc']);
  assert.equal(hit.structuredContent.items[0].title,'Cooling at T < 10 and T > 30');
});

test('a later source linking the DOI and URL coalesces earlier results before limiting',async t=>{
  gdeltClock(t);
  const link='https://journal.example/record';
  const doi='10.1200/abc';
  const server=createCitewire({...config,
    platform:{name:'Journal',siteUrl:'https://journal.example',apiBase:'https://journal.example/api'},
    fetch:async url=>url.includes('journal.example') ? Response.json({items:[{title:'Work',doi,url:link}]})
      :url.includes('www.ebi.ac.uk') ? Response.json(europe)
      :Response.json({articles:[{title:'Work',url:link}]})});
  for(const sources of [['gdelt-doc','europepmc','platform'],['europepmc','gdelt-doc','platform'],['platform','gdelt-doc','europepmc']]){
    for(const limit of [1,10]) {
      const {items}=(await search(server,sources,{limit})).structuredContent;
      assert.equal(items.length,limit===1?1:2);
      assert.equal(items[0].doi,doi);
      assert.equal(items[0].venue,'Energy');
      assert.deepEqual(items[0].sources.map(s=>s.provider),sources);
      if(limit>1) assert.equal(items[1].title,'More');
    }
  }
});

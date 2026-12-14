import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCitewire } from '../src/index.js';

const root = '../apps/insights/';
const now = '2026-12-12T08:20:00Z';
const reportKey = 'a'.repeat(64);
const secret = 'b'.repeat(64);
const id = '1a123456-1111-4111-a111-111111111111';
const usage = { kind:'usage', id, client:'cursor', tool:'news.about', outcome:'success' };
const feedback = {kind:'feedback', role:'developer',industry:'technology',workflow:'research',gap:'setup'};
const visit = {kind:'visit',id,source:'search'};

test('the collector accepts only explicit event shapes and one-way distinct browser/install identities', async () => {
  const {normalize} = await import(root+'events.js');
  const accepted = normalize(usage, secret);
  assert.deepEqual(Object.keys(accepted).sort(), ['kind','id','client','tool','outcome'].sort());
  assert.notEqual(accepted.id,id);
  assert.equal(accepted.id,normalize(usage, secret).id);
  assert.notEqual(accepted.id,normalize(visit, secret).id);
  assert.notEqual(accepted.id,normalize(usage,'c'.repeat(64)).id);
  assert.deepEqual(normalize(feedback, secret),feedback);
  for (const bad of [null, [], {...usage, query:'text'}, {...usage, client:'names'}, {...usage,id:'private'},
    {...usage,tool:'custom.search'},{...usage,outcome:'empty'}, {...visit,source:'http://example.com'},
    {...feedback,extra:'no'}, {...feedback,role: ['developer']}, {...feedback,industry:undefined},
    {...usage, day:'1997-10-01'}, {kind:'install',id,action:'npm'}, {kind:'toString'}]) {
    assert.throws(()=>normalize(bad,secret));
  }
});

test('local storage survives reopening, prunes old days and does not persist raw identities', async t => {
  const {openLedger} = await import(root+'ledger.js');
  const dir = mkdtempSync(join(tmpdir(),'cw-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'events.db');
  let ledger=openLedger(file,secret,'2026-08-01');
  ledger.record(usage,'2026-08-01');
  ledger.record(visit,'2026-12-12');
  ledger.close();
  ledger=openLedger(file,secret,'2026-12-12');
  t.after(()=>ledger.close());
  assert.equal(readFileSync(file).includes(Buffer.from(id)),false);
  const {since,events}=ledger.read('2026-12-12');
  assert.equal(since,'2026-09-14');
  assert.deepEqual(events.map(e=>e.kind), ['visit']);
  assert.equal(events[0].day,'2026-12-12');
  assert.equal(ledger.read('2027-05-01').events.length,0);
});

test('playground uses only the chosen provider, minimal fields, safe result links and bounded queries', async () => {
  const {search} = await import(root+'search.js');
  const body = {provider:'europepmc',query:'energy'};
  let calls=0;
  const upstream=async (url, options)=>{
    calls++;
    assert.equal(new URL(url).hostname,'www.ebi.ac.uk');
    assert.equal(options.redirect,'error');
    return Response.json({resultList:{result:[
      {title:'Energy',doi:'10.1234/example',pubYear:'2024',abstract:'private'},
      {title:'Missing DOI',doi:'javascript:evil',id:'1234'}
    ]}});
  };
  const result=await search(body,upstream);
  assert.deepEqual(result.items,[{title:'Energy',url:'https://doi.org/10.1234/example',year:'2024'}]);
  assert.equal(calls,1);
  for (const bad of [{...body,query:''},{...body,query:'x'.repeat(121)},{...body,url:'https://example.org'},
    {...body,provider:'news'},{...body,query:['x']},null]) await assert.rejects(search(bad, upstream));
  assert.equal(calls,1);
  await assert.rejects(search(body,async()=>new Response('x'.repeat(524289))));
  const papers=await search({provider:'dblp', query:'networks'},async()=>Response.json({
    result:{hits:{hit:[{info:{title:'Networks',url:'https://dblp.org/rec/example',year:'2021'}},{info:{title:'Elsewhere',url:'https://example.com'}}]}}
  }));
  assert.equal(papers.items.length,1);
});

async function setup(t,override={}) {
  const {start}=await import(root+'server.js');
  let time = new Date(now);
  const opts={file:':memory:',secret,reportKey,clock:()=>time,port:0,providers:['europepmc'],
    upstream:async()=>Response.json({resultList:{result:[{title:'Private query result',doi:'10.1234/link',pubYear:'2020'}]}}),...override};
  const app=await start(opts);
  t.after(()=>app.close());
  const {origin}=app;
  function post(path,data,headers={}) {
    return fetch(origin+path,{method:'POST',body:JSON.stringify(data),headers:{'Content-Type':'application/json',origin,...headers}});
  }
  const get=(path,key)=>fetch(origin+path,{headers:key?{authorization:'Basic '+Buffer.from('owner:'+key).toString('base64')}:{}});
  return {...app,post,get,tomorrow(){time=new Date('2026-12-13T00:01:00Z');}};
}

test('only same-origin public actions work, admin access fails closed, POSTs are bounded', async t=>{
  const {start}=await import(root+'server.js');
  for (const opts of [{},{reportKey:'bad',secret},{reportKey,secret:reportKey}]) await assert.rejects(start({...opts,file:':memory:',port:0}));
  const {get,post,origin,ledger}=await setup(t,{providers:[]});
  for (const path of ['/weekly','/weekly.json']) {
    assert.equal((await get(path)).status,401);
    assert.equal((await get(path,'invalid')).status,401);
  }
  for (const p of ['/events.db','/dashboard/demo.js','/server.js','/.env','/api/usage']) assert.equal((await get(p)).status,404);
  assert.equal((await post('/api/event',visit,{origin:'https://unrelated.example'})).status,403);
  assert.equal((await post('/api/event',visit,{'content-type':'text/plain'})).status,415);
  assert.equal((await post('/api/event',{...visit,query:'x'.repeat(3000)})).status,413);
  assert.equal((await post('/api/event',usage)).status,400);
  assert.equal((await post('/api/usage',usage)).status,403);
  assert.equal((await post('/api/event',{...visit,person:'pii'})).status,400);
  assert.equal((await post('/api/search',{provider:'europepmc',query:'test'})).status,503);
  assert.equal((await fetch(origin+'/api/usage',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(visit)})).status,400);
  assert.equal(ledger.read('2026-12-12').events.length,0);
});

test('an actual MCP success, opted-in website, playground and feedback reach only the protected weekly report', async t=>{
  const {withUsage}=await import('../src/usage.js');
  const app=await setup(t);
  const {post,get,origin,ledger}=app;
  const home=await get('/');
  assert.equal(home.status,200);
  const html=await home.text();
  assert.match(html,/id="playground"/);
  assert.match(home.headers.get('content-security-policy'),/script-src 'self'/);
  assert.equal((await post('/api/event',visit)).status,204);
  assert.equal((await post('/api/event',{...visit,kind:'install',action:'copy'})).status,204);
  assert.equal((await post('/api/event',feedback)).status,204);
  const query='unrecorded keywords';
  assert.equal((await post('/api/search',{provider:'europepmc',query})).status,200);
  assert.equal(ledger.read('2026-12-12').events.length,3);
  assert.equal((await post('/api/search',{provider:'europepmc',query,measure:true})).status,200);
  const accepted=Promise.withResolvers();
  const server=withUsage(createCitewire({platform:{name:'Site',siteUrl:'https://site.test',apiBase:'https://site.test/news'}}),
    {enabled:true,id:randomUUID(),client:'cursor',fetchImpl:async(url,opts)=>{
      const response=await fetch(origin+new URL(url).pathname,opts);
      accepted.resolve(response.status); return response;
    }});
  const rpc=await server.handle({id:1,jsonrpc:'2.0',method:'tools/call',params:{name:'news.about',arguments:{query}}});
  assert.equal(rpc.result.isError,false);
  assert.equal(await accepted.promise,204);
  const {events}=ledger.read('2026-12-12');
  assert.equal(events.length,5);
  assert.doesNotMatch(JSON.stringify(events),/unrecorded|private query|10\.1234|111111111111/i);
  app.tomorrow();
  const response=await get('/weekly.json',reportKey);
  assert.equal(response.status,200);
  const report=await response.json();
  assert.equal(report.end,'2026-12-12');
  for(const k of ['visits','visitors','installs','searches','feedback','active','successfulCalls']) assert.equal(report.current[k],1,k);
  const weekly=await get('/weekly',reportKey);
  assert.equal(weekly.status,200);
  assert.equal(weekly.headers.get('cache-control'),'no-store');
  assert.match(await weekly.text(),/CiteWire/);
  assert.equal((await get('/weekly?end=2026-12-13',reportKey)).status,400);
  for(const e of events) if(e.id)assert.ok(!JSON.stringify(report).includes(e.id));
});

test('a disabled measurement preference, invalid payload or throttled request cannot create an analytics row',async t=>{
  const {post,ledger}=await setup(t);
  assert.equal((await post('/api/event',visit,{'sec-gpc':'1'})).status,204);
  assert.equal((await post('/api/search',{provider:'europepmc',query:'trial',measure:true},{dnt:'1'})).status,200);
  assert.equal((await post('/api/search',{provider:'europepmc',query:'trial',measure:'true'})).status,400);
  assert.equal((await post('/api/search',{provider:'europepmc',query:'trial',measure:true,id})).status,400);
  for (let i=0;i<17;i++) assert.equal((await post('/api/search',{provider:'europepmc',query:'trial'})).status,200);
  assert.equal((await post('/api/search',{provider:'europepmc',query:'trial',measure:true})).status,429);
  assert.equal(ledger.read('2026-12-12').events.length,0);
});

test('upstream failures never expose queries and only count when measured',async t=>{
  const app=await setup(t,{upstream:async url=>{throw Error('private '+url)}});
  for (const measure of [false, true]) {
    const res=await app.post('/api/search',{provider:'europepmc',query:'confidential',measure});
    assert.equal(res.status,502);
    assert.doesNotMatch(await res.text(),/private|confidential/);
  }
  assert.deepEqual(app.ledger.read('2026-12-12').events,[
    {day:'2026-12-12',kind:'search',provider:'europepmc',outcome:'error'}
  ]);
});

test('hosted searches honor provider retry delays without exposing upstream text or affecting other sources', async t=>{
  let attempts=0;
  const app=await setup(t,{providers:['europepmc','dblp'],upstream:async url=>{
    if(new URL(url).hostname==='dblp.org') return Response.json({result:{hits:{hit:[]}}});
    attempts++;
    return attempts>1 ? Response.json({resultList:{result:[]}}) :
      new Response('private data',{status:429,headers:{'Retry-After':'121'}});
  }});
  const body={provider:'europepmc',query:'test'};
  for(let i=0;i<2;i++){
    const response=await app.post('/api/search',body);
    assert.equal(response.status,429);
    assert.equal(response.headers.get('retry-after'),'121');
    assert.doesNotMatch(await response.text(),/private data/);
  }
  assert.equal(attempts,1);
  assert.equal((await app.post('/api/search',{...body,provider:'dblp'})).status,200);
  app.tomorrow();
  assert.equal((await app.post('/api/search',body)).status,200);
  assert.equal(attempts,2);
});

test('coverage requires a sample every hour, flags the daily limit and preserves gaps across restart',async t=>{
  const {openLedger}=await import(root+'ledger.js');
  const dir=mkdtempSync(join(tmpdir(),'cw-coverage-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'ledger.db');
  let ledger=openLedger(file,secret,'2026-11-01');
  for(const day of ['2026-11-01','2026-11-03']){
    for(let h=0;h<24;h++) ledger.observe(new Date(day+'T'+String(h).padStart(2,'0')+':05:00Z'));
  }
  for(let i=0;i<5000;i++) ledger.record(usage,'2026-11-03');
  assert.throws(()=>ledger.record(usage,'2026-11-03'),{status:429});
  ledger.close();
  ledger=openLedger(file,secret,'2026-11-05');
  t.after(()=>ledger.close());
  ledger.observe(new Date('2026-11-05T09:00:00Z'));
  assert.deepEqual(ledger.read('2026-11-05').coverage,{
    '2026-11-01':'full','2026-11-03':'partial','2026-11-05':'partial'
  });
  assert.deepEqual(ledger.read('2027-05-01').coverage,{});
});

test('paged reports preserve first successes beyond 30 days without retaining old event detail',async t=>{
  const {openLedger}=await import(root+'ledger.js');
  const {buildReport}=await import(root+'dashboard/report.js');
  const ledger=openLedger(':memory:',secret,'2026-10-01');
  t.after(()=>ledger.close());
  ledger.record(usage,'2026-10-01');
  ledger.record({...usage,outcome:'error',id:randomUUID()},'2026-10-01');
  ledger.record(visit,'2026-10-01');
  ledger.record(usage,'2026-12-12');
  const input=await ledger.reportInput('2026-12-13','2026-12-12');
  assert.equal(input.events.length,1);
  assert.equal(input.firstSuccessDays.size,1);
  const report=buildReport(input.events,input);
  assert.equal(report.current.firstSuccess,0);
  assert.equal(report.current.calls,1);
  assert.equal(report.current.active,1);
  assert.equal(report.current.partial,1);
  assert.equal(report.retention[0].eligible,null);
  assert(!JSON.stringify(report).includes(input.events[0].id));
});

test('optional aggregate reach file supplies completed windows without fabricating installation activity', async t=>{
  const {writeFileSync}=await import('node:fs');
  const dir=mkdtempSync(join(tmpdir(),'cw-reach-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const reachFile=join(dir,'reach.json');
  const days=Array.from({length:7},(_,i)=>({day:'2026-12-'+String(i+5).padStart(2,'0'),homepage:5,categorized:1,downloads:3}));
  writeFileSync(reachFile,JSON.stringify(days));
  const app=await setup(t,{reachFile});
  const read=async()=>await (await app.get('/weekly.json',reportKey)).json();
  const report=await read();
  assert.deepEqual(report.reach.current,{homepage:35,categorized:7,downloads:21});
  assert.equal(report.reach.previous,null);
  assert.equal(report.reach.month,null);
  assert.equal(report.current.active,0);
  const page=await (await app.get('/weekly',reportKey)).text();
  assert.match(page,/npm downloads/i);
  assert.match(page,/No collection history/);
  assert.equal((await app.get('/reach.json')).status,404);
  for (const extra of [days[0],{...days[0],day:'2026-12-12',name:'private'},
    {...days[0],day:'2026-12-12',categorized:6},{...days[0],day:'2026-02-30'}]) {
    writeFileSync(reachFile,JSON.stringify([...days,extra]));
    assert.deepEqual((await read()).reach,{unavailable:true});
  }
});

test('a full daily ledger advises waiting until midnight UTC and accepts new events after reset',async t=>{
  const app=await setup(t);
  for(let i=0;i<5000;i++) app.ledger.record(visit,'2026-12-12');
  const response=await app.post('/api/event',visit);
  assert.equal(response.status,429);
  assert.equal(response.headers.get('retry-after'),String((Date.parse('2026-12-13')-Date.parse(now))/1000));
  app.tomorrow();
  assert.equal((await app.post('/api/event',visit)).status,204);
});

test('a retention cutoff advancing during a report fails closed with a temporary service response',async t=>{
  const {openLedger,shift}=await import(root+'ledger.js');
  const day='2026-12-12';
  const ledger=openLedger(':memory:',secret,shift(day,-89));
  t.after(()=>ledger.close());
  const pending=ledger.reportInput(day,shift(day,-1));
  ledger.maintain(shift(day,1));
  await assert.rejects(pending,{status:503});
});

test('public playground serves only its two read-only citation dependencies from source',async t=>{
  const {get}=await setup(t);
  for (const path of ['formats','records']) {
    const res=await get('/src/research/'+path+'.js');
    assert.equal(res.status,200);
    assert.match(res.headers.get('content-type'),/javascript/);
  }
  for(const path of ['/src/setup.js','/src/research/tools.js','/src/usage.js']) assert.equal((await get(path)).status,404);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';
import {createCitewire} from '../src/index.js';
import {createHosted} from './entry.mjs';
import {serve} from '../apps/insights/server.js';
import {Readable} from 'node:stream';

const keys=()=>randomBytes(32).toString('hex');
const env={CITEWIRE_ID_KEY:keys(),CITEWIRE_REPORT_KEY:keys(),CRON_SECRET:keys(),CITEWIRE_PLAYGROUND:'europepmc'};
const owner={authorization:'Basic '+Buffer.from('owner:'+env.CITEWIRE_REPORT_KEY).toString('base64')};
const smoke={'x-citewire-smoke':env.CRON_SECRET};
const web={origin:'https://citewire.org'};
const cron={authorization:'Bearer '+env.CRON_SECRET};
const day='2026-12-14';

test('hosted service fails closed, separates smoke reports and preserves consent over cold starts',async t=>{
 const files=new Map();
 let now=new Date(day);
 let n=0;
 const store={
  async get(p,o){assert.equal(o.access,'private');assert.equal(o.useCache,false);const hit=files.get(p);return hit?{statusCode:200,stream:new Response(hit.body).body,blob:hit}:null;},
  async put(p,body,o){
   assert.equal(o.access,'private');
   assert.equal(o.ifMatch,files.get(p)?.etag);
   const rec={pathname:p,body,etag:String(++n),size:Buffer.byteLength(body)};
   files.set(p,rec);return rec;
  },
  async del(p,o){assert.equal(o.ifMatch,files.get(p).etag); files.delete(p);},
  async list({prefix}){return {blobs:[...files.values()].filter(v=>v.pathname.startsWith(prefix)),hasMore:false};}
 };
 const upstream=async()=>Response.json({resultList:{result:[{title:'Example',doi:'10.1234/test'}]}});
 const open=()=>createHosted({env,store,upstream,clock:()=>now});
 assert.throws(()=>createHosted({env:{},store}));
 let app=open();
 const server=createServer((req,res)=>app(req.url.split('?')[0],req,res));
 server.listen(0,'127.0.0.1');
 await once(server,'listening');t.after(()=>server.close());
 const send=(path,headers={},body)=>new Promise((resolve,reject)=>{
   const req=request({host:'127.0.0.1',port:server.address().port,path,method:body?'POST':'GET',
     headers:{host:'citewire.org','content-type':'application/json',...headers}},res=>{
      let s='';res.on('data',d=>s+=d);res.on('end',()=>resolve({code:res.statusCode,text:s,headers:res.headers}));
   });
   req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
 });
 assert.equal((await send('/weekly')).code,401);
 assert.equal((await send('/weekly.json')).code,401);
 assert.equal((await send('/api/status')).code,401);
 assert.equal((await send('/api/maintain')).code,401);
 assert.equal((await send('/api/downloads')).code,401);
 const broken=store.get;
 store.get=async (...args)=>{if(args[0].endsWith('traffic.json'))throw new Error('fail');return broken(...args)};
 const degraded=JSON.parse((await send('/weekly.json',owner)).text);
 assert.deepEqual(degraded.reach.failed,['traffic']);
 store.get=broken;
 assert.equal((await send('/api/maintain',cron)).code,204);
 assert.equal((await send('/weekly?end='+day,owner)).code,400);
 assert.equal((await send('/weekly',{...owner,host:'unrelated.example'})).code,403);
 const deployment='citewire-test.vercel.app';
 app=createHosted({env:{...env,VERCEL:'1',VERCEL_ENV:'production',VERCEL_URL:deployment},store,upstream,clock:()=>now});
 assert.equal((await send('/api/maintain',{host:deployment})).code,401);
 assert.equal((await send('/api/maintain',{...cron,host:deployment})).code,204);
 assert.equal((await send('/api/maintain',{...cron,host:'other.vercel.app'})).code,403);
 assert.equal((await send('/weekly',{...owner,host:deployment})).code,403);
 for(let i=0;i<30;i++)assert.equal((await send('/weekly',{'x-vercel-forwarded-for':'192.0.2.1'})).code,401);
 assert.equal((await send('/weekly',{'x-vercel-forwarded-for':'192.0.2.1'})).code,429);
 assert.equal((await send('/weekly',{'x-vercel-forwarded-for':'192.0.2.2'})).code,401);
 app=open();
 const body={kind:'usage',id:randomUUID(),tool:'openalex.search',client:'codex',outcome:'success',mode:'interactive'};
 assert.equal((await send('/api/usage',web,body)).code,403);
 assert.equal((await send('/api/usage',{}, {...body,query:'never persist'})).code,400);
 assert.equal((await send('/api/usage',smoke,body)).code,204);
 const status=async(headers)=>JSON.parse((await send('/api/status',headers)).text);
 assert.equal((await status({...owner,...smoke})).today,1);
 assert.equal((await status(owner)).today,0);
 const submissions=[];
 const usage={id:body.id,enabled:false,client:'codex',mode:'interactive',fetchImpl:async (url,init)=>{
   assert.equal(url,'https://citewire.org/api/usage');
   submissions.push(send('/api/usage',{},JSON.parse(init.body)));
   return new Response(null,{status:204});
 }};
 async function client(enabled){
   usage.enabled=enabled;
   const s=createCitewire({providers:{europepmc:{enabled:true}},fetch:upstream},{usage});
   const result=await s.handle({id:1,jsonrpc:'2.0',method:'tools/call',params:{name:'citewire.search',arguments:{query:'never persist',sources:['europepmc']}}});
   assert.equal(result.result.structuredContent.count,1);
   await new Promise(r=>setImmediate(r));
   for (const response of await Promise.all(submissions))assert.equal(response.code,204);
 }
 await client(false);assert.equal(submissions.length,0);
 await client(true);assert.equal(submissions.length,1);
 await client(false);assert.equal(submissions.length,1);
 assert.equal((await status(owner)).reportedResearch,1);
 assert.equal((await send('/api/event',{...web,'sec-gpc':'1'},{kind:'visit',id:body.id,source:'direct'})).code,204);
 assert.equal((await send('/api/search',web,{query:'never persist',provider:'europepmc'})).code,200);
 assert.equal((await send('/api/search',web,{query:'never persist',provider:'europepmc',measure:true})).code,200);
 assert.equal((await send('/api/event',web,{kind:'feedback',role:'researcher',industry:'technology',workflow:'research',gap:'coverage'})).code,204);
 app=open();
 now=new Date('2026-12-15');
 await client(true);
 now=new Date('2026-12-16');
 const report=await send('/weekly.json',owner);
 assert.equal(report.code,200);assert.match(report.headers['cache-control'],/no-store/);
 const {current}=JSON.parse(report.text);
 assert.ok(JSON.parse(report.text).reach,'hosted reach included');
 assert.equal(current.calls,2);assert.equal(current.repeatResearch,1);
 assert.equal(current.visits,0);assert.equal(current.searches,1);assert.equal(current.feedback,1);
 const html=await send('/weekly',owner);assert.match(html.text,/Weekly adoption/);
 for(const s of [report.text,html.text,JSON.stringify([...files])]){
  for (const blocked of ['never persist',body.id,...Object.values(env).slice(0,3)])assert(!s.includes(blocked));
 }
 now=new Date('2027-03-15');
 assert.equal((await send('/api/maintain',cron)).code,204);
 assert(![...files.keys()].some(k=>k.includes(day)));
});

test('finish an opted-in search write before ending the serverless response',async()=>{
 for(const mode of ['success','storage failure','off','private']){
  const order=[];
  const ledger={async record(event){
   await new Promise(resolve=>setImmediate(resolve));
   order.push(event);
   if(mode==='storage failure')throw Error('offline');
  }};
  const app=serve({origin:web.origin,reportKey:env.CITEWIRE_REPORT_KEY,ledger,clock:()=>new Date(day),
   providers:['europepmc'],upstream:async()=>Response.json({resultList:{result:[{title:'Example',doi:'10.1234/test'}]}})});
  const body=JSON.stringify({provider:'europepmc',query:'never persist',measure:mode!=='off'});
  const req=Object.assign(Readable.from([Buffer.from(body)]),{url:'/api/search',method:'POST',
   headers:{...web,host:'citewire.org','content-type':'application/json',...(mode==='private'?{'sec-gpc':'1'}:{})}});
  const res={setHeader(){},writeHead(code){this.code=code;},end(data){order.push('end');this.body=data;}};
  await app(req,res);
  assert.equal(res.code,200);
  assert.equal(JSON.parse(res.body).items.length,1);
  assert.deepEqual(order,mode==='off'||mode==='private'?['end']:[
   {kind:'search',provider:'europepmc',outcome:'success'},'end'
  ]);
 }
});

test('App credential check requires cron auth and never falls through to dispatch or maintenance',async()=>{
  const {createHosted}=await import('./entry.mjs');
  const key='1'.repeat(64);
  const env={VERCEL_ENV:'production',VERCEL_URL:'deployment.vercel.app',CRON_SECRET:key,
    CITEWIRE_ID_KEY:'2'.repeat(64),CITEWIRE_REPORT_KEY:'3'.repeat(64),CITEWIRE_DISPATCH_TOKEN:'test'};
  let calls=0;
  const app=createHosted({env,clock:()=>new Date('2026-12-17T14:30:00Z'),
    store:{async get(){calls++;throw Error()}},upstream:async()=>{calls++;throw Error()}});
  for(const authorized of [false,true]){
    const headers={host:env.VERCEL_URL,'user-agent':'vercel-cron/1.0','x-citewire-clock':'app-check'};
    if(authorized)headers.authorization='Bearer '+key;
    const res={setHeader(){},end(){}};
    await app('/api/maintain',{method:'GET',url:'/api/maintain',headers},res);
    assert.equal(res.statusCode,authorized?503:401);
    assert.equal(calls,0);
  }
});

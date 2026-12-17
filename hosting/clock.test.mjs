import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,generateKeyPairSync,verify} from 'node:crypto';
import {runClock} from './clock.mjs';

function setup(time='2026-12-17T14:30:02Z'){
  const env={VERCEL_ENV:'production',CRON_SECRET:'1'.repeat(64),CITEWIRE_DISPATCH_TOKEN:'test-only'};
  const files=new Map(),calls=[],runs=[],posts=[];
  const store={async get(name){
    const file=files.get(name);
    return file ? {statusCode:200,blob:file,stream:new Response(file.text).body} : null;
  },async put(name,text,opts){
    if(!opts.ifMatch)assert.equal(opts.allowOverwrite,false);
    assert.equal(opts.access,'private');
    assert.equal(opts.addRandomSuffix,false);
    assert.ok(opts.ttlDays<=7);
    if(files.get(name)?.etag!==opts.ifMatch)throw new Error('contention');
    const etag=(files.get(name)?.etag||'')+'x';
    files.set(name,{text,etag});return {etag};
  }};
  const now=new Date(time);
  const upstream=async(url,opts)=>{
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers.authorization,'Bearer test-only');
    const u=new URL(url);
    assert.equal(u.origin,'https://api.github.com');
    const workflow=u.pathname.match(/^\/repos\/Openly-Useful\/citewire\/actions\/workflows\/(operations|verify-schedule)\.yml\/(runs|dispatches)$/)[1];
    calls.push(workflow);
    if(opts.method==='POST'){
      const body=JSON.parse(opts.body);
      posts.push({workflow,...body});
      if(api.timeout)throw Error('ambiguous');
      if(api.reject)return new Response(null,{status:503});
      return new Response(null,{status:204});
    }
    if(api.broken)return Response.json({total_count:3,workflow_runs:[]});
    const rows=runs.filter(r=>r.workflow_id===(workflow==='operations'?454248379:455878285));
    return Response.json({total_count:rows.length,workflow_runs:rows});
  };
  const api={now,env,store,upstream,files,calls,posts,runs,go:(mode='daily')=>runClock({now,env,store,upstream,mode})};
  return api;
}
const row={workflow_id:454248379,head_branch:'main',id:42,run_attempt:1,
  created_at:'2026-12-17T14:30:20Z',event:'workflow_dispatch',status:'in_progress',conclusion:null,
  display_title:'CiteWire daily 2026-12-17'};

test('Eastern time including DST, no preview or unconfigured dispatch',async()=>{
  for(const time of ['2026-12-17T14:15:00Z','2026-07-03T13:15:00Z','2026-12-17T04:56:00Z']){
    const a=setup(time);await a.go();assert.equal(a.calls.length,0);
  }
  for(const patch of [{VERCEL_ENV:'preview'},{CITEWIRE_DISPATCH_TOKEN:''}]){
    const a=setup();Object.assign(a.env,patch);await a.go();assert.equal(a.calls.length,0);
  }
  const b=setup('2026-07-03T13:30:00Z');await b.go();
  assert.equal(b.posts[0].inputs.day,'2026-07-03');
});

test('only one dispatch across concurrent ticks, with a domain-separated proof',async()=>{
  const a=setup();
  await Promise.all([a.go(),a.go(),a.go()]);
  assert.equal(a.posts.length,1);
  const key=createHmac('sha256',a.env.CRON_SECRET).update('citewire-clock-v1').digest('hex');
  const proof=createHmac('sha256',key).update('daily|2026-12-17').digest('hex');
  assert.deepEqual(a.posts[0],{workflow:'operations',ref:'main',inputs:{mode:'daily',day:'2026-12-17',proof}});
  assert.ok(!JSON.stringify([...a.files]).includes(proof));
});

test('missed tick catches up, failed or ambiguous attempts reconcile before retry',async()=>{
  const a=setup('2026-12-17T15:15:00Z');
  a.reject=true;await a.go();assert.equal(a.posts.length,1);
  a.reject=false;a.timeout=true;a.now.setUTCMinutes(30);await a.go();
  assert.equal(a.posts.length,2);
  a.runs.push(row);a.now.setUTCMinutes(45);await a.go();
  assert.equal(a.posts.length,2);
});

test('legacy schedules, queued, failed, and duplicate runs fence replays',async()=>{
  for(const rows of [[{...row,event:'schedule'}],[row],[{...row,status:'completed',conclusion:'failure'}],[row,row]]){
    const a=setup();a.runs.push(...rows);await a.go();assert.equal(a.posts.length,0);
  }
  const a=setup();a.broken=true;await a.go();assert.equal(a.posts.length,0);
  const b=setup();b.store.put=async()=>{throw Error('storage unavailable')};await b.go();assert.equal(b.posts.length,0);
});

test('independent verification follows completed daily work, never duplicates',async()=>{
  const a=setup('2026-12-17T16:45:00Z');
  a.runs.push({...row,status:'completed',conclusion:'success'});
  await a.go();assert.deepEqual(a.posts,[{workflow:'verify-schedule',ref:'main',inputs:{mode:'daily',day:'2026-12-17'}}]);
  a.runs.push({...row,workflow_id:455878285,display_title:'CiteWire verify daily 2026-12-17'});
  a.now.setUTCMinutes(59);await a.go();assert.equal(a.posts.length,1);
});
test('rehearsal is isolated from production and legacy runs',async()=>{
  const a=setup('2026-12-17T01:00:00Z');
  a.runs.push({...row,event:'schedule',created_at:'2026-12-16T22:15:01Z'});
  await a.go('rehearsal');assert.equal(a.posts[0].inputs.mode,'rehearsal');
  assert.equal(a.posts[0].inputs.day,'2026-12-16');
  await a.go();assert.equal(a.posts.length,1);
});

test('accepted dispatch is durable even with lagging run history',async()=>{
  const a=setup();
  assert.equal(await a.go(),'sent-operations');
  a.now.setUTCMinutes(45);
  assert.equal(await a.go(),'reserved');
  assert.equal(a.posts.length,1);
});

test('Cron authentication and source gate both the regular and rehearsal paths',async()=>{
  const {createHosted}=await import('./entry.mjs');
  const a=setup();
  const app=createHosted({env:{...a.env,CITEWIRE_ID_KEY:'2'.repeat(64),CITEWIRE_REPORT_KEY:'3'.repeat(64),
    VERCEL_URL:'deployment.vercel.app'},clock:()=>a.now,store:a.store,upstream:async(url,opts)=>{
      a.calls.push(url);return new Response(null,{status:503});
    }});
  const ping=async(headers={})=>{
    const res={setHeader(){},end(){}};
    await app('/api/maintain',{method:'GET',url:'/api/maintain',headers:{host:'deployment.vercel.app',...headers}},res);
    return res.statusCode;
  };
  const auth={authorization:'Bearer '+a.env.CRON_SECRET};
  assert.equal(await ping({'user-agent':'vercel-cron/1.0'}),401);
  assert.equal(await ping({'x-citewire-clock':'rehearsal'}),401);
  await ping(auth);
  assert.equal(a.calls.length,0);
  await ping({...auth,'user-agent':'vercel-cron/1.0'});
  assert.equal(a.calls.length,1);
  assert.equal(await ping({...auth,host:'citewire.org','x-citewire-clock':'rehearsal'}),503);
  assert.equal(a.calls.length,2);
});

test('wire format from a recovered Vercel tick passes the real execution gate exactly once',async()=>{
  const {checkClock,windowState}=await import('../.github/scripts/product-review.mjs');
  const a=setup('2026-12-17T15:15:00Z');
  const sha='a'.repeat(40);
  const key=createHmac('sha256',a.env.CRON_SECRET).update('citewire-clock-v1').digest('hex');
  const run={sha,number:10,id:42,attempt:1,event:'workflow_dispatch'};
  const grant={sha,firstDay:'2026-12-17',slots:6,from:+a.now-60000,until:+a.now+7*86400000};
  for(const mode of ['rehearsal','daily']){
    assert.equal(await a.go(mode),'sent-operations');
    const {inputs}=a.posts.at(-1);
    const current={...row,display_title:'CiteWire '+inputs.mode+' '+inputs.day,head_sha:sha,
      created_at:a.now.toISOString(),run_number:10};
    a.runs.push(current);
    const context={inputs,key,run,now:+a.now,reviewHead:sha,runs:a.runs};
    assert.equal(windowState(checkClock(context),grant,+a.now),mode==='daily'?'ready':'hold');
    assert.throws(()=>checkClock({...context,runs:[...a.runs,{...current,id:78}]}));
    await a.go(mode);
  }
  assert.equal(a.posts.length,2);
});

test('an accepted but invisible or stalled run gets audited without replaying operations',async()=>{
  for(const stalled of [true,false]){
    const a=setup();
    await a.go();
    if(stalled)a.runs.push({...row,status:'queued'});
    a.now.setUTCHours(16,45);
    await a.go();
    assert.deepEqual(a.posts.map(p=>p.workflow),['operations','verify-schedule']);
  }
});

const pair=generateKeyPairSync('rsa',{modulusLength:2048});
function installation(){
  const a=setup();
  a.env.CITEWIRE_DISPATCH_TOKEN='retired';
  a.config={appId:'42',installationId:'123',privateKey:pair.privateKey.export({type:'pkcs1',format:'pem'})};
  a.env.CITEWIRE_DISPATCH_APP=JSON.stringify(a.config);
  a.response={token:'test-only',expires_at:'2026-12-17T15:30:02Z',permissions:{actions:'write',metadata:'read'},
    repositories:[{id:1335526820,full_name:'Openly-Useful/citewire'}]};
  a.mints=[];
  a.access=[];
  const upstream=async(url,opts)=>{
    if(url==='https://api.github.com/app/installations/123/access_tokens'){
      a.mints.push(opts);
      return new Response(JSON.stringify(a.response),{status:a.status??201});
    }
    a.access.push(opts.headers.authorization);
    return a.upstream(url,opts);
  };
  a.go=mode=>runClock({...a,mode,upstream});
  return a;
}

test('eligible ticks sign short GitHub App JWTs and use fresh narrowly scoped installation tokens',async()=>{
  const a=installation();
  assert.equal(await a.go(),'sent-operations');
  const [req]=a.mints;
  assert.equal(req.method,'POST');
  assert.equal(req.redirect,'error');
  assert.ok(req.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(req.body),{repository_ids:[1335526820],permissions:{actions:'write'}});
  const [header,payload,sig]=req.headers.authorization.slice(7).split('.');
  assert.equal(JSON.parse(Buffer.from(header,'base64url')).alg,'RS256');
  assert.ok(verify('RSA-SHA256',Buffer.from(header+'.'+payload),pair.publicKey,Buffer.from(sig,'base64url')));
  const claims=JSON.parse(Buffer.from(payload,'base64url'));
  assert.equal(claims.iss,'42');
  assert.ok(claims.iat<+a.now/1000 && claims.exp>+a.now/1000 && claims.exp<=+a.now/1000+600);
  assert.deepEqual(a.access,['Bearer test-only','Bearer test-only']);
  a.now.setUTCMinutes(45);
  assert.equal(await a.go(),'reserved');
  assert.equal(a.mints.length,2);
  assert.equal(a.posts.length,1);
});

test('app-check validates both workflow histories without writing or dispatching',async()=>{
  const a=installation();
  a.now.setUTCHours(12);
  a.response.expires_at='2026-12-17T13:30:02Z';
  assert.equal(await a.go(),'idle');
  assert.equal(a.mints.length,0);
  assert.equal(await a.go('app-check'),'app-ready');
  assert.deepEqual(a.calls,['operations','verify-schedule']);
  assert.equal(a.posts.length+a.files.size,0);
  a.broken=true;
  assert.equal(await a.go('app-check'),'uncertain');
  a.env.VERCEL_ENV='preview';
  assert.equal(await a.go('app-check'),'disabled');
  assert.equal(a.mints.length,2);
  assert.equal(await setup().go('app-check'),'disabled');
});

test('invalid app credentials and unexpected token grants never fall back to a personal token',async()=>{
  for(const config of ['', 'null','{}',JSON.stringify({...installation().config,installationId:'../999'})]){
    const a=installation();
    a.env.CITEWIRE_DISPATCH_APP=config;
    assert.equal(await a.go(),'uncertain');
    assert.equal(a.access.length+a.mints.length,0);
  }
  for(const change of [{token:''},{expires_at:'2026-12-17T14:30:00Z'},{permissions:{actions:'read'}},
    {permissions:{actions:'write',contents:'write'}},{repositories:[{id:123}]},{repositories:[]}, {denied:true}]){
    const a=installation();
    Object.assign(a.response,change);
    if(change.denied)a.status=403;
    assert.equal(await a.go(),'uncertain');
    assert.equal(a.mints.length,1);
    assert.equal(a.access.length+a.files.size,0);
  }
});

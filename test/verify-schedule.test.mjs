import test from 'node:test';
import assert from 'node:assert/strict';
import { verify } from '../.github/scripts/verify-schedule.mjs';

const head = 'a'.repeat(40);
const other = 'b'.repeat(40);
const repository = {id:1335526820,full_name:'Openly-Useful/citewire',private:false};
const api = 'https://api.github.com/repos/Openly-Useful/citewire/actions/';
const now = Date.parse('2026-12-15T16:45:00Z');
const base = {now,sha:head,reviewHead:head,event:'schedule',token:'fixture-token'};
function run(patch={}) {
  return {id:312,workflow_id:454248379,path:'.github/workflows/operations.yml',run_attempt:1,
    status:'completed',conclusion:'success',created_at:'2026-12-15T14:17:00Z',
    repository:{...repository},head_sha:head,head_branch:'main',event:'schedule',...patch};
}
const step = (name,conclusion='success') => ({name,status:'completed',conclusion});
function jobs() {
  const job = {run_id:312,head_sha:head,status:'completed',conclusion:'success'};
  return [
    {...job,name:'public-checks',steps:[
      step('Verify public release, main CI and support counts'),
      step('Check public activity'),
      step('Run independent regression fixtures without credentials')
    ]},
    {...job,name:'bound / product-review',steps:[
      step('Check review window'),
      step('Store and verify review'),
      step('Record review hold','skipped'),step('Verify release binding')
    ]},
    {...job,name:'bound / dashboard-check',steps:[step('Check report slot'),step('Validate protected dashboard'),step('Verify release binding')]}
  ];
}
async function check({runs=[run()],tasks=jobs(),options={},counts={}}={}) {
  const requests = [];
  const request = async (url,init) => {
    requests.push({url,init});
    if (url.startsWith(api+'workflows/operations.yml/runs?')) {
      return Response.json({total_count:counts.runs??runs.length,workflow_runs:runs});
    }
    if (url === api+'runs/312') return Response.json(runs[0]);
    if (url === api+'runs/312/attempts/1/jobs') {
      return Response.json({total_count:counts.jobs??tasks.length,jobs:tasks});
    }
    throw Error('unexpected request');
  };
  const result = await verify({...base,request,...options});
  assert.doesNotMatch(JSON.stringify(result),/fixture-token|::warning::|unexpected request/);
  return {result,requests};
}

test('scheduled verification binds the first attempt and every required job to this revision',async()=>{
  const {result,requests}=await check();
  assert.equal(result.status,'verified');
  assert.equal(result.scheduledVerified,true);
  assert.equal(result.review,'stored');
  assert.equal(result.runId,312);
  const query=new URL(requests[0].url).searchParams;
  assert.equal(query.has('event'),false);
  assert.equal(query.get('branch'),'main');
  assert.equal(query.has('status'),false);
  assert.equal(query.has('head_sha'),false);
  assert.equal(requests.length,2);
  for (const {url,init} of requests) {
    assert.ok(url.startsWith(api));
    assert.equal(init.method??'GET','GET');
    assert.equal(init.redirect,'error');
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer fixture-token');
  }
});

test('Eastern calendar boundaries work across DST and a UTC day rollover',async()=>{
  const summer=Date.parse('2027-07-07T02:00:00Z');
  const {result,requests}=await check({options:{now:summer},runs:[
    run({id:305,created_at:'2027-07-06T03:59:59Z'}),run({created_at:'2027-07-06T13:15:00Z'})
  ]});
  assert.equal(result.scheduledVerified,true);
  assert.equal(new URL(requests[0].url).searchParams.get('created'),'>=2027-07-05');
  assert.equal((await check({runs:[run({created_at:'2026-12-15T04:59:59Z'})]})).result.status,'missing');
});

test('missed, repeated, incomplete and truncated runs fail closed',async()=>{
  for(const input of [
    {runs:[]},{runs:[run(),run({id:91,conclusion:'failure'})]},
    {runs:[run({run_attempt:2})]}, {runs:[run({conclusion:'failure'})]},
    {runs:[run({status:'queued'})]}, {runs:[run({created_at:'bad'})]},
    {runs:[run({created_at:'2026-12-15T18:00:00Z'})]},
    {counts:{runs:2}}, {counts:{jobs:4}}
  ]){
    const {result}=await check(input);
    assert.equal(result.scheduledVerified,false);
    assert.notEqual(result.status,'verified');
  }
  assert.equal((await check({runs:[]})).result.status,'missing');
  assert.equal((await check({runs:[run(),run({id:313})]})).result.status,'duplicate');
});

test('rejects the wrong event, branch, workflow, revision, repository or unsafe run ID before reading jobs',async()=>{
  for (const patch of [{event:'workflow_dispatch'},{workflow_id:444},{path:'another.yml'},
    {head_sha:other},{head_branch:'other'},{id:'::warning::'},
    {repository:{...repository,id:111}},{repository:{...repository,private:true}},
    {repository:{...repository,full_name:'fork/citewire'}}]) {
    const {result,requests}=await check({runs:[run(patch)]});
    assert.equal(result.scheduledVerified,false);
    assert.equal(requests.length,1);
  }
});

test('manual dispatch inspects the latest manual run including a failed attempt and never certifies the schedule',async()=>{
  const options={event:'workflow_dispatch'};
  const {result,requests}=await check({options,counts:{runs:10},runs:[
    run({event:'workflow_dispatch',created_at:'2026-12-14T13:10:22Z'})
  ]});
  const query=new URL(requests[0].url).searchParams;
  assert.equal(query.get('event'),'workflow_dispatch');
  assert.equal(query.has('status'),false);
  assert.equal(query.get('per_page'),'1');
  assert.equal(result.mode,'rehearsal');
  assert.equal(result.status,'verified');
  assert.equal(result.scheduledVerified,false);
  assert.notEqual((await check({options})).result.status,'verified');
});

test('missing, failed, skipped, duplicate or unrelated jobs and steps cannot certify the schedule',async()=>{
  for(const mutate of [
    x=>x.shift(),x=>x.pop(),x=>x.splice(1,1),x=>x.push(x[0]),x=>x.push(x[1]),
    x=>x[0].head_sha=other,x=>x[0].run_id=313,x=>x[1].run_attempt=2,
    x=>x[1].conclusion='skipped',x=>x[0].status='in_progress',
    x=>x[0].steps.pop(),x=>x[0].steps[0].conclusion='failure',x=>x[0].steps[1].conclusion='skipped',
    x=>x[0].steps.push(x[0].steps[0]),x=>x[1].steps[0].conclusion='skipped',
    x=>x[1].steps[1].conclusion='skipped',x=>x[1].steps[2].conclusion='success',
    x=>x[1].steps[1].conclusion='failure',x=>x[1].steps.pop(),x=>x[1].steps.push(x[1].steps[1])
  ]) {
    const tasks=jobs();
    mutate(tasks);
    assert.equal((await check({tasks})).result.scheduledVerified,false,String(mutate));
  }
});

test('a verified hold is distinct from a stored review and an unarmed review',async()=>{
  const tasks=jobs();
  tasks[1].steps[1].conclusion='skipped';
  tasks[1].steps[2].conclusion='success';
  const {result}=await check({tasks});
  assert.equal(result.scheduledVerified,true);
  assert.equal(result.review,'held');
  tasks[1].conclusion='skipped';
  tasks[1].steps=[];
  const unarmed=await check({tasks,options:{reviewHead:other}});
  assert.equal(unarmed.result.scheduledVerified,false);
  assert.equal(unarmed.result.status,'pin-mismatch');
});

test('network failure or untrusted inputs cannot leak free-form text or authorize a verification',async()=>{
  for(const options of [{event:'push'},{token:''},{sha:'::warning::'},
    {request:async()=>{throw Error('::warning::fixture-token')}},
    {request:async()=>new Response('::warning::fixture-token',{status:429})}]){
    const {result}=await check({options});
    assert.notEqual(result.status,'verified');
    assert.equal(result.scheduledVerified,false);
  }
});

test('both modes require a current review pin and successful independent dashboard validation',async()=>{
  for (const event of ['schedule','workflow_dispatch']) {
    const runs=[run({event})];
    for (const reviewHead of [undefined,'',other]) {
      const {result}=await check({runs,options:{event,reviewHead}});
      assert.equal(result.status,'pin-mismatch');
      assert.equal(result.scheduledVerified,false);
    }
    for (const mutate of [
      x=>x.pop(),x=>x[2].conclusion='skipped',x=>x[2].steps[0].conclusion='failure',
      x=>x[2].steps[0].conclusion='skipped',x=>x[2].steps[0].name='wrong',
      x=>x[2].steps[1].conclusion='skipped',x=>x[2].steps[1].name='wrong',
      x=>x[2].steps.push(x[2].steps[0]),x=>x[1].conclusion='skipped'
    ]) {
      const tasks=jobs();
      mutate(tasks);
      const {result}=await check({runs,tasks,options:{event}});
      assert.notEqual(result.status,'verified');
      assert.equal(result.scheduledVerified,false);
    }
  }
});

test('automatic follow-up binds the triggering run and never promotes a rehearsal',async()=>{
  const options={triggerId:'312',event:'workflow_dispatch'};
  const runs=[run({event:'workflow_dispatch'})];
  const {result}=await check({options,runs});
  assert.equal(result.status,'verified');
  assert.equal(result.scheduledVerified,false);
  for(const triggerId of ['313','','0312','null']){
    assert.notEqual((await check({runs,options:{...options,triggerId}})).result.status,'verified');
  }
  assert.equal((await check({options:{triggerId:'312'}})).result.scheduledVerified,true);
});

test('a recovered scheduler reports a missing prior Eastern day without replaying it',async()=>{
  const {result,requests}=await check();
  assert.equal(result.scheduledVerified,true);
  assert.equal(result.previousDay,'2026-12-14');
  assert.equal(result.previousRun,'missing');
  assert.equal(new URL(requests[0].url).searchParams.get('created'),'>=2026-12-14');
  assert.equal(requests.length,2);
  const prior=run({id:310,head_sha:other,created_at:'2026-12-14T14:25:00Z'});
  for(const [items,expected] of [
    [[prior],'completed'],[[{...prior,conclusion:'failure'}],'unsuccessful'],
    [[{...prior,run_attempt:2}],'unsuccessful'],[[prior,{...prior,id:311}],'duplicate'],
    [[{...prior,event:'workflow_dispatch'}],'missing'],
    [[{...prior,created_at:'2026-12-14T04:15:00Z'}],'missing']
  ]) {
    const data=await check({runs:[run(),...items]});
    assert.equal(data.result.previousRun,expected);
    assert.equal(data.result.scheduledVerified,true);
  }
  const manual=await check({runs:[run({event:'workflow_dispatch'})],options:{event:'workflow_dispatch'}});
  assert.equal(Object.hasOwn(manual.result,'previousRun'),false);
});

test('prior schedule coverage uses calendar dates across both DST transitions',async()=>{
  for(const [stamp,prior,previousDay] of [
    ['2027-03-15T04:05:00Z','2027-03-14T05:01:00Z','2027-03-14'],
    ['2027-11-08T04:55:00Z','2027-11-07T03:59:00Z','2027-11-06']
  ]){
    const {result}=await check({options:{now:Date.parse(stamp)+1000},runs:[
      run({created_at:stamp}),run({id:308,created_at:prior})
    ]});
    assert.equal(result.previousDay,previousDay);
    assert.equal(result.previousRun,'completed');
  }
});

test('automatic manual receipt reads the exact ID even when listing has not caught up',async()=>{
  const options={event:'workflow_dispatch',triggerId:'312'};
  const item=run({event:options.event});
  const {result,requests}=await check({runs:[item],options,counts:{runs:0}});
  assert.equal(result.status,'verified');
  assert.deepEqual(requests.map(x=>x.url),[api+'runs/312',api+'runs/312/attempts/1/jobs']);
  for (const patch of [{id:900},{head_sha:other},{run_attempt:2},{event:'schedule'},
      {conclusion:'failure'},{status:'in_progress'},{head_branch:'other'},{workflow_id:71}]) {
    const bad=await check({runs:[{...item,...patch}],options});
    assert.notEqual(bad.result.status,'verified');
    assert.equal(bad.requests.length,1);
  }
  for (const triggerId of ['123/../jobs','012','0','9007199254740993','1?x','']) {
    const bad=await check({options:{...options,triggerId}});
    assert.equal(bad.requests.length,0);
    assert.notEqual(bad.result.status,'verified');
  }
});

const daily={event:'workflow_dispatch',mode:'daily',day:'2026-12-15'};
const clockRun=(mode='daily',patch={})=>run({
  event:'workflow_dispatch',display_title:'CiteWire '+mode+' '+daily.day,...patch
});

test('explicit daily audit distinguishes signed operations from manual and rehearsal runs',async()=>{
  const {result,requests}=await check({options:daily,runs:[
    clockRun(),clockRun('rehearsal',{id:98}),
    run({id:99,event:'workflow_dispatch',display_title:'CiteWire manual'}),
    run({id:101,head_sha:other,created_at:'2026-12-14T14:30:00Z'})
  ]});
  assert.equal(result.scheduledVerified,true);
  assert.equal(result.mode,'scheduled');
  assert.equal(result.previousRun,'completed');
  assert.equal(result.runId,312);
  const query=new URL(requests[0].url).searchParams;
  for(const param of ['event','head_sha','status']) assert.equal(query.has(param),false);
  assert.equal(query.get('created'),'>=2026-12-14');
  for (const patch of [{mode:'invalid'},{day:''},{day:'2026-12-14'},{mode:undefined}]) {
    const bad=await check({options:{...daily,...patch},runs:[clockRun()]});
    assert.notEqual(bad.result.status,'verified');
    assert.equal(bad.requests.length,0);
  }
});

test('stale, failed, duplicate, unsigned and incomplete clock receipts never certify daily checks',async()=>{
  for(const runs of [
    [],[clockRun('rehearsal')],[clockRun('daily',{display_title:'CiteWire manual'})],
    [clockRun('daily',{created_at:'2026-12-14T14:00:00Z'})],
    [clockRun('daily',{display_title:'CiteWire daily 2026-12-14'})],
    [clockRun('daily',{conclusion:'failure'})],
    [clockRun(),clockRun('daily',{id:320,head_sha:other,status:'queued'})],
    [clockRun(),run({id:321})],[clockRun('daily',{run_attempt:2})]
  ]) {
    assert.notEqual((await check({runs,options:daily})).result.status,'verified');
  }
  const tasks=jobs();
  tasks[1].steps[0].conclusion='skipped';
  assert.equal((await check({tasks,options:daily,runs:[clockRun()]})).result.status,'review-unverified');
  assert.equal((await check({counts:{runs:101},options:daily,runs:[clockRun()]})).result.status,'incomplete-list');
});

test('automatic clock receipt binds the exact run and rejects another same-day dispatch',async()=>{
  const options={event:'workflow_dispatch',triggerId:'312'};
  const {result,requests}=await check({options,runs:[clockRun()]});
  assert.equal(requests[0].url,api+'runs/312');
  assert.equal(result.scheduledVerified,true);
  assert.equal(result.runId,312);
  assert.equal((await check({options,runs:[clockRun(),clockRun('daily',{id:91})]})).result.status,'duplicate');
  for(const patch of [{display_title:'CiteWire daily 2026-12-14'},{id:313},{head_sha:other}]) {
    assert.notEqual((await check({options,runs:[clockRun('daily',patch)]})).result.status,'verified');
  }
});

test('clock rehearsal requires the protected hold and never attests a daily review',async()=>{
  for(const options of [{...daily,mode:'rehearsal'},{event:'workflow_dispatch',triggerId:'312'}]) {
    const runs=[clockRun('rehearsal')];
    assert.notEqual((await check({options,runs})).result.status,'verified');
    const tasks=jobs();
    tasks[1].steps[1].conclusion='skipped';
    tasks[1].steps[2].conclusion='success';
    const {result}=await check({options,runs,tasks});
    assert.equal(result.mode,'rehearsal');
    assert.equal(result.scheduledVerified,false);
    assert.equal(result.status,'verified');
    assert.equal(result.review,'held');
  }
});

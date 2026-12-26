import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as gate from './retirement.mjs';
const {readiness}=gate;

const anchor='e7b06fc4ef8bb28dc32dff24cdbe257a12bc96ba', revision='5bc18c580dd9ae944f1784883e0a052ec7b3edc0';
const ok={status:'completed',conclusion:'success'};
const day='2026-12-26', now=Date.parse('2026-12-26T18:30:00Z');
const receipt='2026-12-26T14:33:27.1750345Z {"mode":"scheduled","status":"verified","runId":501,"day":"2026-12-26","scheduledVerified":true,"review":"stored","previousDay":"2026-12-25","previousRun":"completed"}';
const log='2026-12-26T14:33:26.0172334Z ignored\r\n'+receipt+'\r\n';
function fixture(sha=revision,day='2026-12-26',clock=now){
  const run=(id,display_title,at,event='workflow_dispatch')=>({...ok,id,display_title,event,run_attempt:1,
    workflow_id:id===501?454248379:455878285,head_branch:'main',head_sha:sha,created_at:day+'T'+at+'Z',
    path:'.github/workflows/'+(id===501?'operations':'verify-schedule')+'.yml',
    actor:{login:'citewire-scheduler[bot]'},repository:{id:1335526820,full_name:'Openly-Useful/citewire',private:false}});
  const daily=run(501,'CiteWire daily '+day,'14:30:02');
  const completion=run(502,'Verify CiteWire completion','14:33:02','workflow_run');
  const verification=run(503,'CiteWire verify daily '+day,'16:45:02');
  const earlier={...run(500,'Verify CiteWire completion','05:43:01','workflow_run'),actor:{login:'gioabreu'},head_sha:anchor};
  const prior={...daily,id:499,actor:{login:'gioabreu'},display_title:'CiteWire manual',
    created_at:day+'T05:40:00Z',updated_at:day+'T05:42:00Z',head_sha:anchor};
  const dailyPage={total_count:2,workflow_runs:[daily,prior]};
  const ci={...daily,id:498,workflow_id:335304091,path:'.github/workflows/ci.yml',event:'push',actor:{login:'gioabreu'},
    display_title:'CiteWire merge',created_at:day+'T06:08:01Z'};
  const ciPage={total_count:1,workflow_runs:[ci]};
  const auditPage={total_count:3,workflow_runs:[verification,completion,earlier]};
  const job=(id,run_id,name,...steps)=>({...ok,id,run_id,name,head_sha:sha,run_attempt:1,steps:steps.map(name=>({...ok,name}))});
  const checks=job(901,501,'public-checks','Verify public release, main CI and support counts','Check public activity',
    'Run independent regression fixtures without credentials');
  const dashboard=job(902,501,'bound / dashboard-check','Check report slot','Validate protected dashboard');
  const review=job(903,501,'bound / product-review','Check review window','Record review hold',
    'Verify short-lived review identity','Store and verify review');
  review.steps[1].conclusion=review.steps[2].conclusion='skipped';
  review.steps[3].started_at='2026-12-26T14:31:00Z';
  const jobs={total_count:3,jobs:[review,dashboard,checks]};
  const first=job(904,502,'verify-schedule','Verify operations receipt');
  const second=job(905,503,'verify-schedule','Verify operations receipt');
  for(const j of [dashboard,review,first,second])j.steps.push({...ok,name:'Verify release binding'});
  const responses={
    '/branches/main':{name:'main',protected:true,commit:{sha}},
    '/actions/variables/CITEWIRE_REVIEW_HEAD':{value:anchor},
    '/actions/variables/CITEWIRE_BINDING_BASE':{value:sha},
    '/actions/workflows/ci.yml/runs':ciPage,
    '/actions/workflows/454248379/runs':dailyPage,
    '/actions/workflows/455878285/runs':auditPage,
    '/actions/runs/501/attempts/1/jobs':jobs,
    '/actions/runs/502/attempts/1/jobs':{total_count:1,jobs:[first]},
    '/actions/runs/503/attempts/1/jobs':{total_count:1,jobs:[second]},
    '/actions/jobs/904/logs':log,
    '/actions/jobs/905/logs':log.replaceAll('14:33','16:46')
  };
  function get(path){
    if(path.startsWith('/actions/workflows/ci.yml/runs?')){
      const params=new URLSearchParams(path.split('?')[1]);
      if(params.get('head_sha')!==sha||params.get('event')!=='push'||params.get('branch')!=='main')throw Error();
    }
    if(path.startsWith('/actions/workflows/454248379/runs?')&&path.includes('created=')){
      const workflow_runs=dailyPage.workflow_runs.filter(r=>r.created_at>=day);
      return {total_count:workflow_runs.length,workflow_runs};
    }
    const value=responses[path.split('?')[0]];
    if(value===undefined)throw Error('unavailable private data');
    return value;
  }
  return {daily,prior,ci,ciPage,completion,verification,dailyPage,auditPage,jobs,checks,dashboard,review,first,second,responses,get,
    check:(overrides={})=>readiness({sha,day,now:clock,get,...overrides})};
}

test('the reviewed merge can prove one daily despite an earlier manual completion',()=>{
  assert.deepEqual(fixture().check(),{ready:true,sha:revision,day,runId:501,completionId:502,verificationId:503});
});

test('only numeric job log GETs permit ANSI in private pipes, metadata still uses plain JSON',()=>{
  const safeLog=log.replace('ignored','\x1b[32mrunner setup\x1b[0m');
  const run=(command,args,{stdio,env})=>{
    assert.equal('CLEANUP_TOKEN' in env,false);
    if(command!=='gh'||args[0]!=='api'||args[args.indexOf('--method')+1]!=='GET'||
      stdio[1]!=='pipe'||stdio[2]!=='pipe')throw Error();
    return args.includes('--allow-escape-sequences')?safeLog:'{"metadata":true}';
  };
  const captured=gate.read('/actions/jobs/904/logs',run);
  assert.equal(gate.receipt(captured,501,day),true);
  for(const path of ['/branches/main','/actions/runs/502/attempts/1/jobs','/actions/runs/502/logs','/actions/jobs/x/logs'])
    assert.deepEqual(gate.read(path,run),{metadata:true});
});

test('read errors never carry captured output or raw diagnostics',()=>{
  const fail=()=>{throw Object.assign(Error('private diagnostics'),{stdout:log,stderr:'sensitive'})};
  assert.throws(()=>gate.read('/actions/jobs/904/logs',fail),
    e=>e.message==='GitHub read unavailable'&&!('stdout' in e)&&!('stderr' in e)&&!('cause' in e));
});

test('an escape-prefixed second receipt cannot hide alongside a genuine one',()=>{
  const f=fixture();
  f.responses['/actions/jobs/904/logs']+=receipt.replace('Z {','Z \x1b[31m{').replace('501','599');
  assert.deepEqual(f.check(),{ready:false,reason:'completion-receipt'});
});

test('matching mutable settings and evidence cannot authorize an unreviewed revision or the baseline anchor',()=>{
  for(const sha of [anchor,'a'.repeat(40)])assert.deepEqual(fixture(sha).check(),{ready:false,reason:'invalid-input'});
});

test('a new operations run during receipt validation invalidates evidence',()=>{
  const f=fixture();
  const get=path=>{
    if(path==='/actions/jobs/905/logs'){
      f.dailyPage.workflow_runs.push({...f.prior,id:507,status:'queued',created_at:day+'T17:00:00Z'});
      f.dailyPage.total_count++;
    }
    return f.get(path);
  };
  assert.equal(f.check({get}).ready,false);
});

test('invalid revision, missed cleanup window, premature or wrong-day evidence stays blocked',()=>{
  for(const options of [{sha:'main'},{day:'2026-12-25'},{day:'2026-12-27',now:Date.parse('2026-12-28')},
    {day:'2026-12-32'},{now:Date.parse('2026-12-26T15:00Z')}])
    assert.equal(fixture().check(options).ready,false);
});

test('the reviewed verifier produces acceptable receipts against synthetic GitHub data',async()=>{
  const {verify}=await import('../scripts/verify-schedule.mjs');
  const f=fixture();
  const request=async url=>({ok:true,json:async()=>url.endsWith('/jobs')?f.jobs:url.endsWith('/501')?f.daily:f.dailyPage});
  const opts={event:'workflow_dispatch',sha:revision,reviewHead:revision,token:'fixture',now,request};
  const first=await verify({...opts,triggerId:'501'});
  const second=await verify({...opts,mode:'daily',day});
  f.responses['/actions/jobs/904/logs']=JSON.stringify(first);
  f.responses['/actions/jobs/905/logs']=JSON.stringify(second);
  assert.equal(f.check().ready,true);
});

const failures={
  'failed CI':f=>f.ci.conclusion='failure',
  'rerun CI':f=>f.ci.run_attempt=2,
  'wrong workflow CI':f=>f.ci.workflow_id++,
  'pull request CI':f=>f.ci.event='pull_request',
  'wrong ref CI':f=>f.ci.head_branch='pr',
  'wrong SHA CI':f=>f.ci.head_sha=anchor,
  'nonterminal CI':f=>f.ci.status='in_progress',
  'unlinked CI':f=>f.ci.repository={...f.ci.repository,id:123},
  'duplicate CI':f=>{f.ciPage.workflow_runs.push({...f.ci,id:509});f.ciPage.total_count++},
  'incomplete CI':f=>f.ciPage.total_count++,
  'incomplete operations':f=>f.dailyPage.total_count++,
  'newer successful manual':f=>{f.prior.created_at=day+'T17:00:00Z';f.prior.updated_at=day+'T17:03:00Z'},
  'older rerun after daily':f=>f.prior.updated_at=day+'T17:00:00Z',
  'older open manual':f=>f.prior.status='in_progress',
  'older pending operation from a different day':f=>{f.prior.status='queued';f.prior.created_at='2026-12-24T06:00:00Z'},
  'manual rehearsal':f=>f.daily.display_title='CiteWire manual',
  'native schedule':f=>f.daily.event='schedule',
  'wrong actor':f=>f.daily.actor.login='gioabreu',
  'different workflow path':f=>f.completion.path='.github/workflows/ci.yml',
  'different workflow ID':f=>f.verification.workflow_id=454248379,
  'different source repo':f=>f.daily.repository.id++,
  'failed public run':f=>f.daily.conclusion='failure',
  'wrong day':f=>f.daily.created_at='2026-12-26T03:00:00Z',
  'rerun':f=>f.completion.run_attempt++,
  'wrong audit SHA':f=>f.verification.head_sha=anchor,
  'duplicate pending daily at another SHA':f=>{f.dailyPage.workflow_runs.push({...f.daily,id:510,head_sha:anchor,status:'queued'});f.dailyPage.total_count++},
  'duplicate scheduled audit':f=>{f.auditPage.workflow_runs.push({...f.verification,id:511});f.auditPage.total_count++},
  'duplicate completion':f=>{f.auditPage.workflow_runs.push({...f.completion,id:511});f.auditPage.total_count++},
  'truncated runs':f=>f.auditPage.total_count++,
  'truncated jobs':f=>f.jobs.total_count++,
  'wrong job run':f=>f.review.run_id++,
  'wrong job SHA':f=>f.second.head_sha=anchor,
  'wrong job name':f=>f.review.name='product-review',
  'wrong protected name':f=>f.dashboard.name='dashboard-check',
  'unbound review':f=>f.review.steps.pop(),
  'unbound dashboard':f=>f.dashboard.steps.pop(),
  'unbound completion':f=>f.first.steps.pop(),
  'unbound secondary':f=>f.second.steps.pop(),
  'failed slot':f=>f.dashboard.steps[0].conclusion='failure',
  'missing dashboard':f=>f.dashboard.steps.splice(1,1),
  'missing public check':f=>f.checks.steps.pop(),
  'duplicate step':f=>f.review.steps.push(f.review.steps[3]),
  'held':f=>{f.review.steps[1].conclusion='success';f.review.steps[3].conclusion='skipped'},
  'token-only rehearsal':f=>f.review.steps[2].conclusion='success',
  'audit step skipped':f=>f.first.steps[0].conclusion='skipped',
  'same audit job ID':f=>f.second.id=f.first.id,
  'missing audit receipt':f=>f.responses['/actions/jobs/904/logs']='',
  'terminal control in receipt':f=>f.responses['/actions/jobs/904/logs']=log.replace('stored','stored\x1b[0m'),
  'C1 terminal control in receipt':f=>f.responses['/actions/jobs/904/logs']=log.replace('Z {','Z \x9b31m{'),
  'unlinked second audit':f=>f.responses['/actions/jobs/905/logs']=log.replace('501','591'),
  'unlinked completion':f=>f.responses['/actions/jobs/904/logs']=log.replace('501','591'),
  'rehearsal receipt':f=>f.responses['/actions/jobs/904/logs']=log.replace('scheduled','rehearsal'),
  'false verification':f=>f.responses['/actions/jobs/904/logs']=log.replace('true','false'),
  'wrong receipt day':f=>f.responses['/actions/jobs/904/logs']=log.replace('"2026-12-26"','"2026-12-23"'),
  'unverified receipt':f=>f.responses['/actions/jobs/904/logs']=log.replace('verified','missing'),
  'held receipt':f=>f.responses['/actions/jobs/904/logs']=log.replace('stored','held'),
  'extra field':f=>f.responses['/actions/jobs/904/logs']=log.replace('}',',"private":"ignored"}'),
  'duplicate JSON key':f=>f.responses['/actions/jobs/904/logs']=log.replace('"runId"', '"runId":502,"runId"'),
  'duplicate receipt':f=>f.responses['/actions/jobs/904/logs']+=log,
  'anchor moved':f=>f.responses['/actions/variables/CITEWIRE_REVIEW_HEAD'].value=revision,
  'binding moved':f=>f.responses['/actions/variables/CITEWIRE_BINDING_BASE'].value=anchor,
  'main moved':f=>f.responses['/branches/main'].commit.sha=anchor,
};
for(const [name,mutate] of Object.entries(failures))test('blocks '+name,()=>{
  const f=fixture();mutate(f);
  const result=f.check();
  assert.equal(result.ready,false);
  assert.match(result.reason,/^[a-z-]+$/);
  assert.deepEqual(Object.keys(result).sort(),['ready','reason']);
});

const temp='/environments/citewire-retire-once/secrets';
const target='/environments/citewire-agent/secrets';
const own=temp+'/CLEANUP_TOKEN', old=target+'/OPENAI_API_KEY';
function simulation() {
  const f=fixture();
  const legacy={name:'OPENAI_API_KEY',created_at:'2001-01-01',updated_at:'2001-01-01'};
  const sibling={...legacy,name:'OTHER'};
  const current={...legacy};
  const branch={name:'citewire-retire-once',protected:true,commit:{sha:'a'.repeat(40)}};
  f.responses['/branches/citewire-retire-once']=branch;
  f.responses['/environments/citewire-agent']={id:123,name:'citewire-agent'};
  const deleted=[];
  const state={discard:true,remove:true};
  const request=async (path,method='GET')=>{
    if(method==='DELETE'){
      deleted.push(path);
      if(path===own && !state.discard)throw Error('refused');
      if(path===old && !state.remove)throw Error('ambiguous');
      return;
    }
    if(path===temp)return {total_count:0,secrets:[]};
    if(path===target){
      const secrets=deleted.includes(old)?[sibling]:[legacy,sibling];
      return {total_count:secrets.length,secrets};
    }
    if(path===old)return current;
    throw Error();
  };
  const run=(options={})=>gate.cleanup({request,get:f.get,clock:()=>now,head:branch.commit.sha,
    expected:gate.fingerprint(123,legacy),...options});
  return {...f,legacy,current,branch,deleted,request,run,state};
}

test('only two fixed copies removed in order after a verified scheduled write',async()=>{
  const f=simulation();
  assert.equal(await f.run(),'removed');
  assert.deepEqual(f.deleted,[own,old]);
});

for(const [name,mutate] of Object.entries(failures))test('discards temporary token only on '+name,async()=>{
  const f=simulation();
  mutate(f);
  assert.equal(await f.run(),'held');
  assert.deepEqual(f.deleted,[own]);
});

for(const [name,change] of Object.entries({
  'moved cleanup ref':()=>({head:'b'.repeat(40)}),
  'unprotected branch':f=>{f.branch.protected=false},
  'recreated environment':f=>{f.responses['/environments/citewire-agent'].id++},
  'updated secret':f=>{f.current.updated_at='2001-01-02'},
  'recreated secret':f=>{f.current.created_at='2001-01-02'},
  'wrong target':f=>{f.current.name='OTHER'},
  'unapproved metadata':()=>({expected:'different'}),
  'early execution':()=>({clock:()=>Date.parse('2026-12-26T17:00Z')}),
  'stale execution':()=>({clock:()=>Date.parse('2026-12-27T00:01Z')}),
  'clock changed before delete':()=>{
    let first=true;
    return {clock:()=>{if(first){first=false;return now}return now+86400000}};
  },
  'token still stored':f=>({request:(p,m)=>p===temp?{total_count:1,secrets:[{}]}:f.request(p,m)}),
  'incomplete target inventory':f=>({request:(p,m)=>p===target?{total_count:1,secrets:[]}:f.request(p,m)})
}))test('blocks legacy deletion on '+name,async()=>{
  const f=simulation();
  assert.notEqual(await f.run(change(f)),'removed');
  assert.deepEqual(f.deleted,[own]);
});

test('ambiguous deletion never retries or asserts success',async()=>{
  for(const key of ['discard','remove']){
    const f=simulation();
    f.state[key]=false;
    assert.equal(await f.run(),'unconfirmed');
    assert.deepEqual(f.deleted,key==='discard'?[own]:[own,old]);
  }
});

test('requires a complete unchanged inventory of other secrets on readback',async()=>{
  const f=simulation();
  const request=(p,m)=>p===target && f.deleted.includes(old)?{total_count:0,secrets:[]}:f.request(p,m);
  assert.equal(await f.run({request}),'unconfirmed');
  assert.deepEqual(f.deleted,[own,old]);
});

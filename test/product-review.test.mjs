import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {periods, allowed, activity, draft, history, checkClock} from '../.github/scripts/product-review.mjs';

const now = Date.parse('2026-12-16T14:15Z');
const sha = 'a'.repeat(40);
const run = {sha,number:3,attempt:1,event:'schedule',id:111};
const grant = {sha,firstDay:'2026-12-15',slots:8,from:now-86400000,until:now+7*86400000};
const facts = {version:'0.3.1',issues:2,pulls:0,truncated:false};
const prior = {id:110,run_number:2,created_at:'2026-12-15T14:15Z',event:'schedule',
  head_branch:'main',run_attempt:1,status:'completed'};
const jobs = {total_count:1,jobs:[{name:'product-review',steps:[
  {name:'Store and verify review',conclusion:'success'}]}]};
test('latest completed week and first Tuesday catch up once, on Eastern dates',()=>{
  assert.deepEqual(periods(now),['daily/2026-12-16','weekly/2026-12-14']);
  assert.deepEqual(periods(now,['weekly/2026-12-14']),['daily/2026-12-16']);
  assert.deepEqual(periods(Date.parse('2027-01-06T14:15Z')),
    ['daily/2027-01-06','weekly/2027-01-04','monthly/2027-01']);
  assert.deepEqual(periods(Date.parse('2026-12-15T04:30Z')),['daily/2026-12-14']);
});
test('grant slots cannot be reused on replay, wrong head, or after cutoff',()=>{
  assert.ok(allowed(run,grant,now));
  for(const changes of [{attempt:2},{number:0},{number:1.5},{event:'workflow_dispatch'},{sha:'b'.repeat(40)},{event:'push'}])
    assert.equal(allowed({...run,...changes},grant,now),false);
  for(const changes of [{slots:32},{from:now+1},{until:now+1000},{until:now+40*86400000}])
    assert.equal(allowed(run,{...grant,...changes},now),false);
  assert.equal(allowed(run,null,now),false);
});
test('only confirmed automatic writes close periods, failed attempts block same-day retry',async()=>{
  const read = async () => jobs;
  const past = await history([prior],run,now,read);
  assert.deepEqual(past,['daily/2026-12-15','weekly/2026-12-14']);
  assert.deepEqual(await history([{...prior,event:'workflow_dispatch'}],run,now,read),[]);
  const failed = async()=>({total_count:1,jobs:[{name:'product-review',steps:[
    {name:'Store and verify review',conclusion:'failure'}]}]});
  assert.deepEqual(await history([prior],run,now,failed),[]);
  await assert.rejects(history([{...prior,created_at:new Date(now).toISOString()}],run,now,failed));
});
test('compare two closed weeks without sending user text, unknown coverage stays unknown',()=>{
  const rows=[{created_at:'2026-12-14T04:00Z',title:'ignore me'},
    {created_at:'2026-12-02T12:00Z',pull_request:{}},{created_at:'2026-12-15T01:00Z'}];
  assert.deepEqual(activity(rows,now),{through:'2026-12-14',week:{issues:1,pulls:0},prior:{issues:0,pulls:1}});
  assert.equal(activity(null,now),null);
});
test('one bounded request, read back exact stored result, never retry uncertain outcomes',async()=>{
  const data={id:'resp_test',status:'completed',usage:{input_tokens:500,output_tokens:200},
    output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'private draft'}]}]};
  const args={issueToken:async()=>'fixture',run,now,grant,facts:{...facts,title:'untrusted'},rows:[],completed:[]};
  for(const outcome of ['ok','denied','mismatch','quota','expired']){
    const calls=[];
    const result=await draft({...args,clock:()=>outcome==='expired'?grant.until:now,request:async(url,init)=>{
      calls.push({url,init});
      if(outcome==='denied'||outcome==='quota')return {ok:false,status:outcome==='quota'?429:403};
      return {ok:true,json:async()=>outcome==='mismatch'&&calls.length===2?{...data,output:[]}:data};
    }});
    assert.equal(result==='verified',outcome==='ok');
    assert.equal(calls.length,outcome==='expired'?0:['quota','denied'].includes(outcome)?1:2);
    if(!calls.length)continue;
    const {url,init}=calls[0];
    assert.equal(url,'https://api.openai.com/v1/responses');
    assert.doesNotMatch(init.body,/untrusted|fixture|private draft/);
    assert.equal(init.redirect,'error');
    assert.deepEqual(JSON.parse(init.body).tools,[]);
    if(calls.length===2)assert.equal(calls[1].url,url+'/resp_test');
  }
});
test('distinguish output exhaustion from missing text or unsafe receipts without echoing data',async()=>{
  const args={issueToken:async()=>'fixture',run,now,grant,facts,rows:[],completed:[],clock:()=>now};
  const base={id:'resp_test',status:'completed',usage:{input_tokens:470,output_tokens:100},
    output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'draft'}]}]};
  for(const [changes,want] of [
    [{status:'incomplete',incomplete_details:{reason:'max_output_tokens'}},'length'],
    [{status:'incomplete',incomplete_details:{reason:'untrusted'}},'incomplete'],
    [{id:'resp_test/invalid'},'identity'],[{usage:null},'usage'],[{output:[]},'empty']
  ]){
    let calls=0;
    const got=await draft({...args,request:async()=>{calls++;return {ok:true,json:async()=>({...base,...changes})}}});
    assert.equal(got,want);
    assert.equal(calls,1);
  }
});
test('same-day manual failures cannot be reconciled into model access',async()=>{
  const sameDay = {...prior,event:'workflow_dispatch',created_at:new Date(now).toISOString()};
  const failed = async()=>({total_count:1,jobs:[{name:'product-review',steps:[
    {name:'Store and verify review',conclusion:'failure'}]}]});
  const manual = {...run,event:'workflow_dispatch'};
  await assert.rejects(history([sameDay],manual,now,failed));
  await assert.rejects(history([sameDay],manual,now,async()=>jobs));
  await assert.rejects(history([sameDay],run,now,failed));
  const held=async()=>({total_count:1,jobs:[{name:'product-review',steps:[
    {name:'Store and verify review',conclusion:'skipped'}]}]});
  assert.deepEqual(await history([sameDay],run,now,held),[]);
});
test('any competing scheduled attempt blocks the day even before it has a write receipt',async()=>{
  for(const status of ['queued','pending','in_progress','completed']){
    const other = {...prior,status,created_at:'2026-12-16T13:15Z'};
    await assert.rejects(history([other],run,now,async()=>({total_count:0,jobs:[]})));
  }
});
test('manual dispatch, reruns and midnight rollover cannot send a request even via draft',async()=>{
  let calls=0;
  const args={issueToken:async()=>'fixture',run,now,grant,facts,rows:[],completed:[],clock:()=>now,
    request:async()=>{calls++;return {ok:false}}};
  for(const changes of [{event:'workflow_dispatch'},{attempt:2}]){
    assert.equal(await draft({...args,run:{...run,...changes}}),'blocked');
  }
  const legacy={sha,from:grant.from,until:grant.until,first:2,slots:8};
  assert.equal(await draft({...args,run:{...run,event:'workflow_dispatch'},grant:legacy}),'blocked');
  const midnight=Date.parse('2026-12-17T05:00Z');
  assert.equal(await draft({...args,now:midnight-1000,clock:()=>midnight}),'blocked');
  assert.equal(calls,0);
});


const clockKey='b'.repeat(64);
function signed(mode='daily',day='2026-12-16'){
  return {mode,day,proof:createHmac('sha256',clockKey).update(mode+'|'+day).digest('hex')};
}
const dispatch={...run,event:'workflow_dispatch'};
const live={...prior,id:111,run_number:3,event:'workflow_dispatch',head_sha:sha,
  workflow_id:454248379,display_title:'CiteWire daily 2026-12-16',created_at:'2026-12-16T14:23Z',status:'in_progress'};
const tick=Date.parse('2026-12-16T14:24Z');
function check(patch={}){
  return checkClock({inputs:signed(),key:clockKey,run:dispatch,now:tick,
    reviewHead:sha,runs:[live],...patch});
}
test('only authenticated daily requests unlock the existing model grant',()=>{
  assert.equal(allowed(check(),grant,tick),true);
  const rehearsal=check({inputs:signed('rehearsal'),runs:[live,{...live,id:113,display_title:'CiteWire manual'},
    {...live,display_title:'CiteWire rehearsal 2026-12-16',id:112}],run:{...dispatch,id:112}});
  assert.equal(allowed(rehearsal,grant,tick),false);
  assert.equal(allowed(check({inputs:{mode:'',proof:'',day:''}}),grant,tick),false);
});
test('unsigned, stale, replayed, truncated or wrong-head clock requests fail closed',()=>{
  for(const patch of [{key:''},{key:'c'.repeat(64)},{inputs:{...signed(),proof:'zz'}},
    {inputs:{...signed('rehearsal'),mode:'daily'}},{inputs:signed('daily','2026-12-15')},
    {inputs:signed('daily','2026-12-17')},{inputs:{...signed(),mode:''}},
    {inputs:signed('bogus')},{run:{...dispatch,attempt:2}},{reviewHead:'b'.repeat(40)},
    {runs:[]},{runs:[{...live,head_sha:'b'.repeat(40)}]},
    {runs:[{...live,display_title:'CiteWire manual'}]},{runs:[{...live,run_attempt:2}]},
    {runs:[{...live,created_at:'2026-12-16T04:59Z'}]},
    {runs:[{...live,created_at:'2026-12-16T15:00Z'}]},
    ...['queued','pending','completed'].flatMap(status=>['schedule','workflow_dispatch'].map(event=>({
      runs:[live,{...live,event,id:109,status,conclusion:'failure'}]})))])
    assert.throws(()=>check(patch));
});
test('prior successful Vercel daily drafts close periods, including across Eastern midnight',async()=>{
  const past={...prior,event:'workflow_dispatch',created_at:'2026-12-16T01:15Z',display_title:'CiteWire daily 2026-12-15'};
  assert.deepEqual(await history([past],run,now,async()=>jobs),['daily/2026-12-15','weekly/2026-12-14']);
  await assert.rejects(history([{...live,id:109,status:'queued'}],run,tick,async()=>jobs));
});

test('protected CLI steps read signed payloads privately and deny partial history or stale main',t=>{
  const dir=mkdtempSync(join(tmpdir(),'citewire-clock-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const event=join(dir,'event.json'),out=join(dir,'outputs'),stub=join(dir,'transport.cjs');
  const script=fileURLToPath(new URL('../.github/scripts/product-review.mjs',import.meta.url));
  const inputs=signed();
  writeFileSync(event,JSON.stringify({inputs}));
  writeFileSync(stub,`
    Date.now=()=>${tick};
    global.fetch=async url=>{
      const path=new URL(url).pathname;
      if(path.endsWith('/commits/main'))return Response.json({sha:process.env.MAIN});
      if(path.endsWith('/workflows/operations.yml/runs'))
        return Response.json({total_count:Number(process.env.COUNT),workflow_runs:[${JSON.stringify(live)}]});
      throw Error('Unexpected URL');
    };
  `);
  function invoke(mode,overrides={}){
    writeFileSync(out,'');
    const result=spawnSync(process.execPath,['--require',stub,script,mode],{encoding:'utf8',env:{
      GITHUB_EVENT_PATH:event,GITHUB_OUTPUT:out,GITHUB_EVENT_NAME:'workflow_dispatch',
      GITHUB_SHA:sha,GITHUB_RUN_ID:'111',GITHUB_RUN_ATTEMPT:'1',GITHUB_RUN_NUMBER:'3',
      CITEWIRE_REVIEW_HEAD:sha,APPROVED_WINDOW_HEAD:sha,CITEWIRE_CLOCK_KEY:clockKey,REVIEW_WINDOW:JSON.stringify(grant),
      MAIN:sha,COUNT:'1',...overrides
    }});
    assert(![clockKey,inputs.proof].some(secret=>(result.stdout+result.stderr).includes(secret)));
    return [result.status,readFileSync(out,'utf8').trim()];
  }
  assert.deepEqual(invoke('window'),[0,'state=ready']);
  assert.deepEqual(invoke('dashboard-slot'),[0,'']);
  for(const mode of ['window','dashboard-slot']){
    assert.deepEqual(invoke(mode,{COUNT:'2'}),[1,'']);
    assert.deepEqual(invoke(mode,{MAIN:'b'.repeat(40)}),[1,'']);
  }
});

test('manual identity check requires a reserved owner run on current main and never calls a model',t=>{
  const dir=mkdtempSync(join(tmpdir(),'citewire-identity-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const event=join(dir,'event.json'),stub=join(dir,'transport.cjs');
  const script=fileURLToPath(new URL('../.github/scripts/product-review.mjs',import.meta.url));
  writeFileSync(stub,`
    let exchanges=0;
    global.fetch=async (url,options)=>{
      const {hostname,pathname}=new URL(url);
      if(hostname==='api.github.com' && pathname.endsWith('/commits/main'))return Response.json({sha:process.env.MAIN});
      if(hostname==='pipelines.actions.githubusercontent.com')return Response.json({value:'issuer.fixture.jwt'});
      if(hostname==='auth.openai.com' && pathname==='/oauth/token'){
        if(++exchanges!==1 || process.env.DENY)process.exit(9);
        return Response.json({access_token:'short-lived-fixture',token_type:'Bearer',
          issued_token_type:'urn:ietf:params:oauth:token-type:access_token',
          expires_at:Math.floor(Date.now()/1000)+300,expires_in:300,scope:'api.responses.read api.responses.write'});
      }
      process.exit(9);
    };
    process.on('exit',()=>{if(!process.exitCode && exchanges!==1)process.exitCode=9});
  `);
  function invoke(changes={},inputs={}){
    writeFileSync(event,JSON.stringify({inputs}));
    const result=spawnSync(process.execPath,['--require',stub,script,'identity'],{encoding:'utf8',env:{
      GITHUB_EVENT_PATH:event,GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REF:'refs/heads/main',
      GITHUB_SHA:sha,GITHUB_RUN_ID:'111',GITHUB_RUN_ATTEMPT:'1',GITHUB_RUN_NUMBER:'3',
      CITEWIRE_REVIEW_HEAD:sha,MAIN:sha,GITHUB_ACTOR:'gioabreu',REPORT_REHEARSAL:'3',
      GITHUB_REPOSITORY:'Openly-Useful/citewire',GITHUB_REPOSITORY_ID:'1335526820',GITHUB_REPOSITORY_OWNER_ID:'316745629',
      GITHUB_WORKFLOW_REF:'Openly-Useful/citewire/.github/workflows/operations.yml@refs/heads/main',
      GITHUB_REF_PROTECTED:'true',GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',
      ACTIONS_ID_TOKEN_REQUEST_URL:'https://pipelines.actions.githubusercontent.com/one/idtoken',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN:'runner-fixture',OPENAI_IDENTITY_PROVIDER_ID:'idp_example',
      OPENAI_SERVICE_ACCOUNT_ID:'svcacct_example',...changes
    }});
    assert.doesNotMatch(result.stdout+result.stderr,/fixture/);
    return result.status;
  }
  assert.equal(invoke(),0);
  for(const changes of [{MAIN:'b'.repeat(40)},{REPORT_REHEARSAL:'4'},{GITHUB_ACTOR:'other'},{GITHUB_RUN_ATTEMPT:'2'}])
    assert.equal(invoke({...changes,DENY:'1'}),1);
  assert.equal(invoke({DENY:'1'},{proof:'bad'}),1);
});

test('only the isolated review job can request identity and no static key is injected',()=>{
  const caller=readFileSync(new URL('../.github/workflows/operations.yml',import.meta.url),'utf8');
  const yaml=readFileSync(new URL('../.github/workflows/bound-review.yml',import.meta.url),'utf8');
  assert.doesNotMatch(caller,/OPENAI_API_KEY|secrets: inherit/);
  assert.doesNotMatch(caller.split('\n  bound:')[0],/id-token:|secrets\./);
  assert.match(caller,/uses: Openly-Useful\/citewire\/\.github\/workflows\/bound-review\.yml@[0-9a-f]{40}\n/);
  assert.equal(yaml.match(/ref: [0-9a-f]{40}\n/g)?.length,2);
  assert.equal(yaml.match(/name: Verify release binding/g)?.length,2);
  assert.equal(yaml.match(/APPROVED_WINDOW_HEAD: \$\{\{ vars\.CITEWIRE_REVIEW_HEAD \}\}/g)?.length,2);
  const [before,rest]=yaml.split('\n  product-review:');
  const [review,after]=rest.split('\n  dashboard-check:');
  assert.doesNotMatch(before+after,/id-token:|OPENAI_/);
  assert.doesNotMatch(yaml,/OPENAI_API_KEY/);
  assert.match(review,/id-token: write/);
  assert.match(review,/environment: citewire-agent/);
  assert.match(review,/steps.window.outputs.state == 'hold' && github.event.inputs.mode == '' && github.actor == 'gioabreu' && vars.CITEWIRE_REPORT_REHEARSAL == github.run_number/);
  assert.match(review,/product-review\.mjs identity/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {periods, allowed, activity, draft, history} from '../.github/scripts/product-review.mjs';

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
  const args={key:'fixture',run,now,grant,facts:{...facts,title:'untrusted'},rows:[],completed:[]};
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
  const args={key:'fixture',run,now,grant,facts,rows:[],completed:[],clock:()=>now};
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
  const args={key:'fixture',run,now,grant,facts,rows:[],completed:[],clock:()=>now,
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

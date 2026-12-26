// One-time, branch-only maintenance. Never print credentials, raw receipts or diagnostics.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const repo='Openly-Useful/citewire', anchor='e7b06fc4ef8bb28dc32dff24cdbe257a12bc96ba';
const reviewed='5bc18c580dd9ae944f1784883e0a052ec7b3edc0';
const repository={id:1335526820,full_name:repo,private:false};
const eastern=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'});
const success={status:'completed',conclusion:'success'};
function check(ok){if(!ok)throw Error();}
function matches(row,fields){check(Object.entries(fields).every(([k,v])=>row?.[k]===v));}
function one(rows){check(rows.length===1);return rows[0];}
function list(page,key){
  const rows=page[key];
  check(Array.isArray(rows) && rows.length===page.total_count &&
    rows.every(r=>Number.isSafeInteger(r.id)&&r.id>0) && new Set(rows.map(r=>r.id)).size===rows.length);
  return rows;
}

// Keep runner formatting in memory, even on a failed gh call. Never print the return
// value of a job log read. Pass it straight to receipt().
export function read(path,run=execFileSync){
  const jobLog=/^\/actions\/jobs\/[1-9]\d*\/logs$/.test(path);
  const args=['api','--hostname','github.com','--method','GET'];
  if(jobLog)args.push('--allow-escape-sequences');
  try {
    const output=run('gh',[...args,'repos/'+repo+path],
      {stdio:['ignore','pipe','pipe'],encoding:'utf8',timeout:20000,maxBuffer:4*1024*1024,
        env:{GH_TOKEN:process.env.GH_TOKEN,PATH:process.env.PATH,HOME:process.env.HOME,GH_PROMPT_DISABLED:'1'}});
    return jobLog ? output : JSON.parse(output);
  }catch{throw Error('GitHub read unavailable');}
}

// The reviewed verifier prints exactly one canonical JSON line. Match only that
// allowlist, including key order, so duplicate fields and extra output cannot pass.
export function receipt(log,runId,day){
  const raw=one(log.split(/\r?\n/).filter(s=>s.includes('{') && s.includes('"mode"')));
  check(!/[\u0000-\u001f\u007f-\u009f]/.test(raw));
  const line=raw.replace(/^\uFEFF?\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z +/,'');
  const previousDay=new Date(Date.parse(day)-86400000).toISOString().slice(0,10);
  check(['completed','unsuccessful','duplicate','missing'].some(previousRun=>line===JSON.stringify({
    mode:'scheduled',status:'verified',runId,day,scheduledVerified:true,review:'stored',previousDay,previousRun})));
  return true;
}

export function readiness({sha,now=Date.now(),day=eastern.format(now),get=read}){
  let reason='invalid-input';
  try {
    check(sha===reviewed && day==='2026-12-26' && Number.isSafeInteger(now) && day===eastern.format(now));
    const slot=Date.parse(day+'T09:30:00-05:00'), auditSlot=Date.parse(day+'T11:45:00-05:00');
    function runs(id){
      const query=new URLSearchParams({branch:'main',per_page:'100'});
      if(id===455878285)query.set('created','>='+day);
      const rows=list(get('/actions/workflows/'+id+'/runs?'+query),'workflow_runs');
      for(const r of rows){
        matches(r,{workflow_id:id,head_branch:'main'});
        check(typeof r.display_title==='string' && typeof r.event==='string' && Date.parse(r.created_at)<=now);
      }
      return rows;
    }
    function scheduled(run,event,file,title,earliest){
      matches(run,{...success,event,path:'.github/workflows/'+file+'.yml',display_title:title,run_attempt:1,head_sha:sha});
      matches(run.repository,repository);
      check(run.actor?.login==='citewire-scheduler[bot]' && Date.parse(run.created_at)>=earliest);
    }
    function jobs(run,count){
      const rows=list(get('/actions/runs/'+run.id+'/attempts/1/jobs'),'jobs');
      check(rows.length===count);
      for(const j of rows){
        matches(j,{...success,run_id:run.id,head_sha:sha});
        check((j.run_attempt===undefined||j.run_attempt===1) && Array.isArray(j.steps));
      }
      return rows;
    }
    function job(rows,name,required,skipped=[]){
      const j=one(rows.filter(r=>r.name===name));
      for(const step of [...required,...skipped])
        matches(one(j.steps.filter(s=>s.name===step)),{status:'completed',conclusion:skipped.includes(step)?'skipped':'success'});
      return j;
    }

    reason='daily-run';
    const title='CiteWire daily '+day;
    const sameDay=r=>eastern.format(Date.parse(r.created_at))===day;
    function latestDaily(){
      // Inspect the whole main history, including open runs from earlier Eastern dates.
      const all=runs(454248379);
      const run=one(all.filter(r=>sameDay(r)&&(r.event==='schedule'||r.display_title===title)));
      scheduled(run,'workflow_dispatch','operations',title,slot);
      const start=Date.parse(run.created_at);
      for(const r of all)if(r.id!==run.id)
        check(r.status==='completed' && Date.parse(r.created_at)<start && Date.parse(r.updated_at)<=start);
      return run;
    }
    const daily=latestDaily();
    const primary=jobs(daily,3);
    reason='daily-checks';
    job(primary,'public-checks',['Verify public release, main CI and support counts','Check public activity',
      'Run independent regression fixtures without credentials']);
    job(primary,'bound / dashboard-check',['Verify release binding','Check report slot','Validate protected dashboard']);
    const store='Store and verify review';
    const review=job(primary,'bound / product-review',['Verify release binding','Check review window',store],
      ['Record review hold','Verify short-lived review identity']);
    const started=Date.parse(review.steps.find(s=>s.name===store).started_at);
    check(started>=Date.parse(daily.created_at) && started<=now && eastern.format(started)===day);

    reason='audit-runs';
    const audits=runs(455878285).filter(sameDay), follow='Verify CiteWire completion', timed='CiteWire verify daily '+day;
    // The earlier manual migration rehearsal has its own completion audit.
    const completion=one(audits.filter(r=>r.display_title===follow && Date.parse(r.created_at)>=Date.parse(daily.created_at)));
    const verification=one(audits.filter(r=>r.display_title===timed || r.event==='schedule'));
    check(new Set([daily.id,completion.id,verification.id]).size===3);
    scheduled(completion,'workflow_run','verify-schedule',follow,started);
    scheduled(verification,'workflow_dispatch','verify-schedule',timed,Math.max(auditSlot,started));
    const auditJob=r=>job(jobs(r,1),'verify-schedule',['Verify release binding','Verify operations receipt']);
    const first=auditJob(completion), second=auditJob(verification);
    check(new Set([...primary,first,second].map(j=>j.id)).size===5);
    for(const [label,j] of [['completion-receipt',first],['verification-receipt',second]]){
      reason=label;
      receipt(get('/actions/jobs/'+j.id+'/logs'),daily.id,day);
    }

    reason='main-ci';
    const ci=one(list(get('/actions/workflows/ci.yml/runs?head_sha='+reviewed+'&branch=main&event=push&per_page=1'),'workflow_runs'));
    matches(ci,{...success,workflow_id:335304091,path:'.github/workflows/ci.yml',run_attempt:1,
      head_branch:'main',head_sha:reviewed,event:'push'});
    matches(ci.repository,repository);
    reason='binding';
    check(get('/actions/variables/CITEWIRE_REVIEW_HEAD').value===anchor);
    check(get('/actions/variables/CITEWIRE_BINDING_BASE').value===reviewed);
    const branch=get('/branches/main');
    check(branch.name==='main' && branch.protected===true && branch.commit.sha===reviewed);
    reason='operations-changed';
    matches(latestDaily(),{id:daily.id,created_at:daily.created_at});
    return {ready:true,sha,day,runId:daily.id,completionId:completion.id,verificationId:verification.id};
  }catch{return {ready:false,reason};}
}

const temp='/environments/citewire-retire-once/secrets';
const target='/environments/citewire-agent/secrets';
const legacy=target+'/OPENAI_API_KEY';
const own=temp+'/CLEANUP_TOKEN';

// GitHub exposes metadata only. Bind to the original environment, name and both timestamps.
export function fingerprint(id,secret){
  return createHash('sha256').update(JSON.stringify([id,secret.name,secret.created_at,secret.updated_at])).digest('hex');
}

function evidence(path){
  if(path==='/actions/variables/CITEWIRE_REVIEW_HEAD')return {value:process.env.CITEWIRE_REVIEW_HEAD};
  if(path==='/actions/variables/CITEWIRE_BINDING_BASE')return {value:process.env.CITEWIRE_BINDING_BASE};
  return read(path);
}

async function requestSecret(path,method='GET'){
  const write=method==='DELETE';
  check(write?[own,legacy].includes(path):method==='GET' && [temp,target,legacy].includes(path));
  const token=process.env.CLEANUP_TOKEN;
  check(token);
  const result=await fetch('https://api.github.com/repos/'+repo+path,{
    method,redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json'}
  });
  check(result.status===(write?204:200));
  if(!write)return result.json();
}

function inventory(page){
  const rows=page.secrets;
  check(Array.isArray(rows) && page.total_count===rows.length && new Set(rows.map(s=>s.name)).size===rows.length);
  for(const s of rows)check(s.name && s.created_at && s.updated_at);
  return rows;
}

function validTime(time){
  return time>=Date.parse('2026-12-26T17:05Z') && time<Date.parse('2026-12-26T23:50Z');
}

export async function cleanup({request=requestSecret,get=evidence,clock=Date.now,head=process.env.GITHUB_SHA,
  expected='52c0bc51df36d3eb88911610390cdf1e2ce6af4078689176753aa46f959ac5b2'}={}){
  let result='unconfirmed';
  try{
    // Drop the temporary copy first, even when the daily run is missing or held.
    await request(own,'DELETE');
    check(inventory(await request(temp)).length===0);
    result='held';
    const now=clock();
    check(validTime(now));
    const branch=get('/branches/citewire-retire-once');
    matches(branch,{name:'citewire-retire-once',protected:true});
    check(/^[0-9a-f]{40}$/.test(head) && branch.commit.sha===head);
    check(readiness({sha:reviewed,get,now}).ready);

    const env=get('/environments/citewire-agent');
    check(env.name==='citewire-agent' && Number.isSafeInteger(env.id));
    const before=inventory(await request(target));
    const original=one(before.filter(s=>s.name==='OPENAI_API_KEY'));
    check(fingerprint(env.id,original)===expected);
    // The API has no conditional delete. Make the last read directly before the single write.
    check(fingerprint(env.id,await request(legacy))===expected && validTime(clock()));
    result='unconfirmed';
    await request(legacy,'DELETE');
    const after=inventory(await request(target));
    check(after.length===before.length-1 && !after.some(s=>s.name==='OPENAI_API_KEY'));
    const digest=rows=>JSON.stringify(rows.map(s=>fingerprint(env.id,s)).sort());
    check(digest(after)===digest(before.filter(s=>s!==original)));
    return 'removed';
  }catch{return result;}
}

function preflight(){
  // Read only public metadata and previously verified audit receipts. No write credential.
  check(!process.env.CLEANUP_TOKEN && evidence('/actions/variables/CITEWIRE_REVIEW_HEAD').value===anchor &&
    evidence('/actions/variables/CITEWIRE_BINDING_BASE').value===reviewed);
  const main=read('/branches/main');
  check(main.protected && main.commit.sha===reviewed && read('/environments/citewire-agent').name==='citewire-agent');
  for(const id of [157732828130,157839970331])
    receipt(read('/actions/jobs/'+id+'/logs'),51082789957,'2026-12-22');
  const held=read('/actions/jobs/160484858505/logs');
  check(held.includes('"review":"held"'));
  try{receipt(held,51907390159,'2026-12-26');}catch{return;}
  throw Error();
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    if(process.argv[2]==='preflight'){
      preflight();
      console.log('Read-only checks passed');
    }else{
      check(process.argv[2]==='cleanup');
      matches(process.env,{GITHUB_REPOSITORY:repo,GITHUB_REPOSITORY_ID:'1335526820',
        GITHUB_REF:'refs/heads/citewire-retire-once',GITHUB_ACTOR_ID:'117056626',
        GITHUB_RUN_ATTEMPT:'1',GITHUB_EVENT_NAME:'push',RUNNER_ENVIRONMENT:'github-hosted'});
      const outcome=await cleanup();
      console.log('Cleanup outcome: '+outcome);
      if(outcome!=='removed')process.exitCode=1;
    }
  }catch{
    console.log('Checks unavailable');
    process.exitCode=1;
  }
}

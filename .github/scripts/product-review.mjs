// Private drafts from public metadata only. Never run issue text, model output or package code.
import {createHmac,timingSafeEqual} from 'node:crypto';
import {appendFileSync,readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {observe} from './operations.mjs';
import {reviewToken} from './review-identity.mjs';

const day = 86400000;
const date = t => new Date(t).toISOString().slice(0,10);
const eastern = t => new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'}).format(t);
const count = n => Number.isSafeInteger(n) && n >= 0;
function monday(t) {
  const yesterday = Date.parse(eastern(t))-day;
  return yesterday-((new Date(yesterday).getUTCDay()+6)%7)*day;
}
export function periods(t, completed=[]) {
  const end = monday(t);
  const due = ['daily/'+eastern(t)];
  if (date(end)>='2026-12-14') due.push('weekly/'+date(end));
  const month = date(end+day).slice(0,7);
  if (month>='2027-01') due.push('monthly/'+month);
  return due.filter(x=>!completed.includes(x));
}

// Allocate one slot per Eastern date. Subtract the calendar labels as UTC
// dates so that a 23-hour or 25-hour day still consumes exactly one slot.
// Missed dates expire. Manual runs never consume or extend this grant.
function remaining(run,g,t) {
  if (!g || typeof g!=='object' || Array.isArray(g) || Object.keys(g).length!==5 ||
      !['sha','from','until','firstDay','slots'].every(name=>Object.hasOwn(g,name)) ||
      typeof g.sha!=='string' || !/^[a-f0-9]{40}$/.test(g.sha) || run?.sha!==g.sha ||
      run.event!=='schedule' || run.attempt!==1 || !count(run.number) || run.number<1 ||
      ![g.slots,g.from,g.until,t].every(count) || g.slots<1 || g.slots>31 ||
      g.until>8640000000000000 || g.from>t || t+120000>=g.until || g.until-g.from>31*day ||
      typeof g.firstDay!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(g.firstDay)) return 0;
  const first = Date.parse(g.firstDay);
  if (!Number.isFinite(first) || date(first)!==g.firstDay) return 0;
  const elapsed = (Date.parse(eastern(t))-first)/day;
  return elapsed>=0 && elapsed<g.slots ? g.slots-elapsed : 0;
}

export function allowed(run,g,t) {
  return remaining(run,g,t)>0;
}

export function windowState(run,grant,now) {
  const daysLeft = remaining(run,grant,now);
  if (!daysLeft) return 'hold';
  return grant.until-now<=2*day || daysLeft<=2 ? 'ending':'ready';
}

// A title can reserve a date, but never authorizes a model request. Only
// first-attempt dispatches with a valid signature can enter the schedule path.
function daily(row) {
  return row.event==='schedule' || (row.event==='workflow_dispatch' &&
    row.display_title==='CiteWire daily '+eastern(Date.parse(row.created_at)));
}

export function checkClock({inputs,key,run,now,reviewHead,runs}) {
  if (run.event!=='workflow_dispatch' || run.attempt!==1 || run.sha!==reviewHead ||
      !/^[a-f0-9]{40}$/.test(run.sha) || !count(run.id) || !run.id || !count(run.number) || !run.number) throw Error();
  const {mode='',day='',proof=''}=inputs;
  if (mode==='' && day==='' && proof==='') return run;
  if (!['daily','rehearsal'].includes(mode) || day!==eastern(now) ||
      typeof key!=='string' || !/^[a-f0-9]{64}$/.test(key) ||
      typeof proof!=='string' || !/^[a-f0-9]{64}$/.test(proof)) throw Error();
  const expected=createHmac('sha256',key).update(mode+'|'+day).digest();
  if (!timingSafeEqual(expected,Buffer.from(proof,'hex'))) throw Error();
  const title='CiteWire '+mode+' '+day;
  const matches=runs.filter(row=>eastern(Date.parse(row.created_at))===day &&
    (row.display_title===title || (mode==='daily' && row.event==='schedule')));
  const [current]=matches;
  if (matches.length!==1 || current.event!=='workflow_dispatch' ||
      current.id!==run.id || current.workflow_id!==454248379 || current.head_branch!=='main' ||
      current.head_sha!==run.sha || current.run_attempt!==1 || current.run_number!==run.number ||
      Date.parse(current.created_at)>now) throw Error();
  return {...run,event:mode==='daily'?'schedule':'rehearsal'};
}

export async function history(runs,run,now,read) {
  const completed = new Set();
  for (const past of runs) {
    if (past.id===run.id || past.head_branch!=='main') continue;
    const time = Date.parse(past.created_at);
    if (!Number.isFinite(time) || !count(past.id)) throw Error();
    // Even a failed, queued or incomplete schedule reserves its day. A
    // manual dashboard rehearsal without a model write does not.
    if (daily(past) && eastern(time)===eastern(now)) throw Error();
    if (time<now-36*day || past.status==='queued' || past.status==='pending') continue;
    const result = await read('/actions/runs/'+past.id+'/attempts/1/jobs');
    if (result.total_count!==result.jobs.length) throw Error();
    const jobs=result.jobs.filter(j=>['product-review','bound / product-review'].includes(j.name));
    if (jobs.length>1) throw Error();
    const write = jobs[0]?.steps
      ?.find(s=>s.name==='Store and verify review');
    if (!write || write.conclusion==='skipped') continue;
    if (eastern(time)===eastern(now)) throw Error();
    if (write.conclusion==='success' && daily(past)) {
      for (const p of periods(time)) completed.add(p);
    }
  }
  return [...completed];
}

// GitHub sorts by creation time. Stop on a closed page or an older record.
// The page cap leaves the entire comparison unknown instead of reporting a prefix.
export async function recentRows(read,now) {
  const since = monday(now)-29*day;
  const rows = [];
  for (let page=1;page<=5;page++) {
    const batch = await read('/issues?state=all&sort=created&direction=desc&per_page=100&page='+page);
    if (!Array.isArray(batch) || batch.length>100) throw Error();
    for (const row of batch) {
      const time = Date.parse(row.created_at);
      if (!Number.isFinite(time)) throw Error();
      if (time<since) return rows;
      rows.push({created_at:new Date(time).toISOString(),pull_request:!!row.pull_request});
    }
    if (batch.length<100) return rows;
  }
  throw Error();
}

export function reportDue(run,runs,now,slot) {
  if (run.attempt!==1 || !count(run.number) || run.number===0) return false;
  if (run.event==='workflow_dispatch') return String(run.number)===slot;
  if (run.event!=='schedule') return false;
  const today = runs.filter(r=>eastern(Date.parse(r.created_at))===eastern(now));
  const [item] = today;
  return today.length===1 && item.id===run.id && item.workflow_id===454248379 &&
    item.head_sha===run.sha && item.event==='schedule' && item.head_branch==='main' &&
    item.run_attempt===1 && item.run_number===run.number;
}

export function activity(rows,now) {
  if (!Array.isArray(rows)) return null;
  const end = monday(now)+day;
  const week = {issues:0,pulls:0}, prior = {...week};
  for (const row of rows) {
    const ms = Date.parse(row.created_at);
    if (!Number.isFinite(ms)) return null;
    if (ms<end && ms>=end-14*day) {
      const target = ms>=end-7*day ? week : prior;
      target[row.pull_request?'pulls':'issues']++;
    }
  }
  return {through:date(end-day),week,prior};
}

export function snapshot(rows,now) {
  const closed = activity(rows,now);
  if (!closed) return null;
  const end = monday(now)+day;
  const last30 = {issues:0,pulls:0};
  for (const row of rows) {
    const ms = Date.parse(row.created_at);
    if (ms>=end-30*day && ms<end) last30[row.pull_request?'pulls':'issues']++;
  }
  const priority = closed.week.issues>closed.prior.issues ? 'triage-issues'
    : closed.week.pulls>closed.prior.pulls ? 'review-pulls':'monitor';
  return {...closed,last30,priority};
}

const endpoint = 'https://api.openai.com/v1/responses';
const output = r => r.output?.find(x=>x.type==='message' && x.role==='assistant')
  ?.content?.find(x=>x.type==='output_text')?.text;
export async function draft({issueToken,run,grant,now,completed,facts,rows,clock=Date.now,request=fetch}) {
  const {version,issues,pulls,truncated} = facts;
  if (typeof issueToken!=='function' || !allowed(run,grant,now) || truncated!==false || !count(issues) || !count(pulls) ||
      !/^\d{1,10}\.\d{1,10}\.\d{1,10}$/.test(version) || typeof version!=='string') return 'blocked';
  const due = periods(now,completed);
  if (!due.includes('daily/'+eastern(now))) return 'blocked';
  const input = JSON.stringify({product:'CiteWire',version,main:run.sha,openIssues:issues,
    openPullRequests:pulls,opened:activity(rows,now),periods:due,rehearsal:run.event!=='schedule'});
  const body = JSON.stringify({model:'gpt-5.4-mini-2026-03-17',store:true,tools:[],
    reasoning:{effort:'none'},text:{verbosity:'low'},max_output_tokens:900,input,
    instructions:'Write a private CiteWire brief in at most 160 words total. One short bullet per requested period only. Daily: date, rehearsal status, aligned GitHub/npm/MCP versions, green main CI, compare new issue and PR counts when known. Suggest a timeout recovery fix for this news MCP server with no silent retries, acceptance test and rollback. Only if weekly is listed: one first-search experiment, channel, metric and stop rule. Only if monthly is listed: evidence needed to weigh managed support vs open source. Preserve MIT, opt-in reporting and attribution. Never infer users, revenue or traffic or claim actions.'});
  const timely=t=>allowed(run,grant,t) && t>=now && t-now<=240000 && eastern(t)===eastern(now);
  const start=clock();
  if (!timely(start) || Buffer.byteLength(body)>2400) return 'blocked';
  const token=await issueToken();
  const instant=clock();
  if (!token || instant<start || !timely(instant)) return 'blocked';
  const options = {headers:{authorization:'Bearer '+token,'content-type':'application/json'},redirect:'error'};
  const response = await request(endpoint,{...options,method:'POST',body,signal:AbortSignal.timeout(45000)});
  if (!response.ok) return 'rejected';
  const result = await response.json();
  const text = output(result);
  if (result.status!=='completed') {
    return result.status==='incomplete' && result.incomplete_details?.reason==='max_output_tokens'
      ? 'length':'incomplete';
  }
  if (typeof result.id!=='string' || !/^resp_[a-zA-Z0-9_-]{1,180}$/.test(result.id)) return 'identity';
  if (typeof text!=='string' || !text.trim()) return 'empty';
  if (!count(result.usage?.input_tokens) || result.usage.input_tokens>4000 ||
      !count(result.usage.output_tokens) || result.usage.output_tokens>900) return 'usage';
  const read = await request(endpoint+'/'+result.id,{...options,signal:AbortSignal.timeout(15000)});
  if (!read.ok) return 'unconfirmed';
  const saved = await read.json();
  return saved.id===result.id && saved.status==='completed' && output(saved)===text ? 'verified':'unconfirmed';
}

function githubRead(env) {
  const read = async suffix => {
    const r = await fetch('https://api.github.com/repos/Openly-Useful/citewire'+suffix,{
      headers:{authorization:'Bearer '+env.GH_TOKEN},redirect:'error',signal:AbortSignal.timeout(10000)});
    if (!r.ok) throw Error();
    return r.json();
  };
  return read;
}

function currentRun(env) {
  return {sha:env.GITHUB_SHA,number:Number(env.GITHUB_RUN_NUMBER),id:Number(env.GITHUB_RUN_ID),
    attempt:Number(env.GITHUB_RUN_ATTEMPT),event:env.GITHUB_EVENT_NAME};
}

async function clockRun(env,now,runs) {
  // Read the untrusted payload directly, never interpolate the proof in a
  // workflow step, job name, shell command, environment dump or log.
  const {inputs}=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
  if (!runs && inputs?.mode) {
    const read=githubRead(env);
    if ((await read('/commits/main')).sha!==env.GITHUB_SHA) throw Error();
    const data=await read('/actions/workflows/operations.yml/runs?branch=main&per_page=100&created=%3E='+eastern(now));
    runs=data.workflow_runs;
    if (!Array.isArray(runs) || data.total_count!==runs.length) throw Error();
  }
  return checkClock({inputs,key:env.CITEWIRE_CLOCK_KEY,run:currentRun(env),now,
    reviewHead:env.CITEWIRE_REVIEW_HEAD,runs});
}

export function reviewWindow(env) {
  try {
    const grant=JSON.parse(env.REVIEW_WINDOW);
    // This process receives the immutable funding anchor and the output
    // of the release check. Never update dates or persist a new grant.
    if (!/^[a-f0-9]{40}$/.test(env.APPROVED_WINDOW_HEAD) ||
        grant?.sha!==env.APPROVED_WINDOW_HEAD || env.CITEWIRE_REVIEW_HEAD!==env.GITHUB_SHA) return null;
    return {...grant,sha:env.CITEWIRE_REVIEW_HEAD};
  } catch { return null; }
}

async function main(env) {
  const now = Date.now();
  const grant = reviewWindow(env);
  const read = githubRead(env);
  const runs = await read('/actions/workflows/operations.yml/runs?branch=main&per_page=100&created=%3E='+date(now-37*day));
  if (!Array.isArray(runs.workflow_runs) || runs.total_count!==runs.workflow_runs.length) throw Error();
  const run=await clockRun(env,now,runs.workflow_runs);
  if (windowState(run,grant,now)==='hold') return 'blocked';
  const current = runs.workflow_runs.find(r=>r.id===run.id);
  if (Date.parse(current.created_at)<grant.from) throw Error();
  const completed = await history(runs.workflow_runs,run,now,read);
  const facts = await observe(env.GH_TOKEN);
  const rows = await recentRows(read,now);
  if ((await read('/commits/main')).sha!==run.sha) return 'blocked';
  return draft({issueToken:()=>reviewToken(env),run,grant,now,completed,facts,rows});
}

async function execute(mode,env) {
  if (mode==='identity') {
    // Exercise only the token exchange in an explicitly reserved manual slot.
    const now=Date.now();
    const run=await clockRun(env,now);
    if (run.event!=='workflow_dispatch' || env.GITHUB_ACTOR!=='gioabreu' ||
        !reportDue(run,[],now,env.REPORT_REHEARSAL) ||
        (await githubRead(env)('/commits/main')).sha!==run.sha) throw Error();
    await reviewToken(env);
    console.log('Verified temporary Responses permissions. No model request.');
    return;
  }
  if (mode==='window') {
    const now=Date.now();
    const state = windowState(await clockRun(env,now),reviewWindow(env),now);
    appendFileSync(env.GITHUB_OUTPUT,'state='+state+'\n');
    if (state==='ending') console.log('::warning::Review authorization nearing its limit. Recheck before renewal.');
    return;
  }
  if (mode==='dashboard-slot') {
    const now=Date.now();
    const run=await clockRun(env,now);
    if (run.event==='workflow_dispatch' && !reportDue(run,[],now,env.REPORT_REHEARSAL)) throw Error();
    return;
  }
  if (mode==='activity') {
    const now = Date.now();
    const rows = await recentRows(githubRead(env),now);
    const data = snapshot(rows,now);
    if (!data) throw Error();
    console.log(JSON.stringify(data));
    return;
  }
  if (mode!=='draft') throw Error();
  const status = await main(env);
  console.log('Review status: '+status);
  if (status!=='verified') process.exitCode=1;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  execute(process.argv[2],process.env).catch(()=>{
    console.error('Operation could not be verified.');
    process.exitCode=1;
  });
}

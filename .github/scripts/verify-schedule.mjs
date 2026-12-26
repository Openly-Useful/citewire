// Independent receipt check. Read workflow metadata only, never logs or private drafts.
import {pathToFileURL} from 'node:url';

const repository = 'Openly-Useful/citewire';
const actions = 'https://api.github.com/repos/' + repository + '/actions/';
const eastern = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'});
const succeeded = row => row?.status==='completed' && row.conclusion==='success';
const positive = id => Number.isSafeInteger(id) && id>0;

function unique(rows,name) {
  const matches = rows.filter(row=>row.name===name);
  return matches.length===1 ? matches[0] : null;
}

function successfulJob(jobs,name,run) {
  const job = unique(jobs,name);
  return succeeded(job) && job.run_id===run.id && job.head_sha===run.head_sha &&
    (job.run_attempt===undefined || job.run_attempt===1) && Array.isArray(job.steps) ? job : null;
}

function reviewOutcome(jobs,run) {
  const review = successfulJob(jobs,'bound / product-review',run);
  if (!review || !succeeded(unique(review.steps,'Verify release binding')) ||
      !succeeded(unique(review.steps,'Check review window'))) return null;
  const store = unique(review.steps,'Store and verify review');
  const hold = unique(review.steps,'Record review hold');
  if (store?.status!=='completed' || hold?.status!=='completed') return null;
  if (succeeded(store) && hold.conclusion==='skipped') return 'stored';
  if (succeeded(hold) && store.conclusion==='skipped') return 'held';
  return null;
}

export async function verify({event,triggerId,mode:requested,day:targetDay,sha,reviewHead,token,now=Date.now(),request=fetch}) {
  let mode = event==='schedule' ? 'scheduled' : event==='workflow_dispatch' ? 'rehearsal' : 'invalid';
  const fail = status => ({mode,status,scheduledVerified:false,review:'unverified'});
  if (mode==='invalid' || !token || typeof sha!=='string' || !/^[a-f0-9]{40}$/.test(sha) ||
      !Number.isFinite(now)) return fail('invalid-context');
  if (reviewHead!==sha) return fail('pin-mismatch');
  async function read(suffix) {
    const response = await request(actions+suffix,{
      headers:{authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(12000)
    });
    if (!response.ok) throw Error();
    return response.json();
  }
  try {
    const today = eastern.format(now);
    // Check yesterday as well so a missed day remains visible when both timers resume.
    // Subtract a calendar date, not 24 hours of local time across a DST transition.
    const previousDay = new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
    let clock = requested;
    let direct;
    if (requested!==undefined || targetDay!==undefined) {
      if (triggerId!==undefined || event!=='workflow_dispatch' ||
          !['daily','rehearsal'].includes(requested) || targetDay!==today) return fail('invalid-context');
    }
    if (event==='workflow_dispatch' && triggerId!==undefined) {
      // Read by immutable ID even if the list endpoint has not caught up.
      const id = Number(triggerId);
      if (!positive(id) || String(id)!==triggerId) return fail('invalid-trigger');
      direct = await read('runs/'+id);
      if (direct.id!==id || direct.event!==event) return fail('trigger-mismatch');
      for (const kind of ['daily','rehearsal']) {
        if (!direct.display_title?.startsWith('CiteWire '+kind+' ')) continue;
        if (direct.display_title!=='CiteWire '+kind+' '+today ||
            eastern.format(Date.parse(direct.created_at))!==today) return fail('invalid-date');
        clock = kind;
      }
    }
    const scheduled = event==='schedule' || clock==='daily';
    if (scheduled) mode='scheduled';
    const fullDay = scheduled || !!clock;
    let runs = direct ? [direct] : [];
    if (!direct || fullDay) {
      // Include other revisions, failures and native schedules during migration.
      const query = new URLSearchParams(fullDay
        ? {branch:'main',created:'>='+previousDay,per_page:'100'}
        : {event,branch:'main',head_sha:sha,per_page:'1'});
      const page = await read('workflows/operations.yml/runs?'+query);
      const count = page.total_count;
      if (!Array.isArray(page.workflow_runs) || !Number.isSafeInteger(count) || count<0 ||
          page.workflow_runs.length!==(fullDay ? count : Math.min(count,1))) return fail('incomplete-list');
      for (const row of page.workflow_runs) {
        if (direct && row.id===direct.id) continue;
        runs.push(row);
      }
    }
    const candidates = [], previous = [];
    for (const run of runs) {
      const time = Date.parse(run.created_at);
      if (!Number.isFinite(time) || time>now) return fail('invalid-date');
      const day = eastern.format(time);
      if (!fullDay) {
        if (run.display_title?.startsWith('CiteWire daily ') ||
            run.display_title?.startsWith('CiteWire rehearsal ')) return fail('invalid-context');
        candidates.push(run);
        continue;
      }
      const daily = run.event==='schedule' ||
        (run.event==='workflow_dispatch' && run.display_title==='CiteWire daily '+day);
      const rehearsal = run.event==='workflow_dispatch' && run.display_title==='CiteWire rehearsal '+day;
      if (day===today && (scheduled ? daily : rehearsal)) candidates.push(run);
      if (scheduled && day===previousDay && daily && run.head_branch==='main' &&
          run.repository?.id===1335526820 && run.workflow_id===454248379) previous.push(run);
    }
    if (!candidates.length) return fail('missing');
    if (candidates.length!==1) return fail('duplicate');
    const [run] = candidates;
    if (triggerId!==undefined && String(run.id)!==triggerId) return fail('trigger-mismatch');
    if (!positive(run.id) || run.repository?.id!==1335526820 || run.repository.full_name!==repository ||
        run.repository.private!==false || run.workflow_id!==454248379 || run.path!=='.github/workflows/operations.yml' ||
        run.event!==event || run.head_branch!=='main' || run.head_sha!==sha) return fail('identity-mismatch');
    if (run.run_attempt!==1) return fail('rerun');
    if (!succeeded(run)) return fail('run-unsuccessful');

    const data = await read('runs/'+run.id+'/attempts/1/jobs');
    if (!Array.isArray(data.jobs) || data.total_count!==data.jobs.length) return fail('incomplete-jobs');
    const checks = successfulJob(data.jobs,'public-checks',run);
    const required = ['Verify public release, main CI and support counts','Check public activity',
      'Run independent regression fixtures without credentials'];
    if (!checks || !required.every(name=>succeeded(unique(checks.steps,name)))) return fail('public-unverified');
    const dashboard = successfulJob(data.jobs,'bound / dashboard-check',run);
    if (!dashboard || !succeeded(unique(dashboard.steps,'Verify release binding')) ||
        !succeeded(unique(dashboard.steps,'Check report slot')) ||
        !succeeded(unique(dashboard.steps,'Validate protected dashboard'))) return fail('dashboard-unverified');
    const review = reviewOutcome(data.jobs,run);
    if (!review || (clock==='rehearsal' && review!=='held')) return fail('review-unverified');
    const result = {mode,status:'verified',runId:run.id,day:eastern.format(Date.parse(run.created_at)),
      scheduledVerified:scheduled,review};
    if (scheduled) {
      // This describes only run-level history. Never certify yesterday's jobs from today's receipt.
      result.previousDay = previousDay;
      result.previousRun = !previous.length ? 'missing' : previous.length>1 ? 'duplicate' :
        previous[0].run_attempt===1 && succeeded(previous[0]) ? 'completed' : 'unsuccessful';
    }
    return result;
  } catch {
    return fail('unavailable');
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const follow = process.env.GITHUB_EVENT_NAME==='workflow_run';
  const result = await verify({
    event:follow ? process.env.SOURCE_EVENT : process.env.GITHUB_EVENT_NAME,
    mode:follow ? undefined : process.env.VERIFY_MODE,
    day:follow ? undefined : process.env.VERIFY_DAY,
    triggerId:follow ? (process.env.SOURCE_ID || '') : undefined,sha:process.env.GITHUB_SHA,
    reviewHead:process.env.CITEWIRE_REVIEW_HEAD, token:process.env.GH_TOKEN});
  console.log(JSON.stringify(result));
  if (result.previousRun && result.previousRun!=='completed') {
    console.log('::warning::Check the prior daily run for '+result.previousDay+' ('+result.previousRun+').');
  }
  if (result.status!=='verified') process.exitCode=1;
}
